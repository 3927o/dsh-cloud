import { createHash, randomUUID } from 'node:crypto'
import { fork, spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { extract } from 'tar'
import { AgentEntity, VersionEntity, lockAgent, requireAgent, type VersionRow } from '@dsh-cloud/database'
import type { DatabaseAccess } from '@dsh-cloud/database-client'
import { PlatformError } from '@dsh-cloud/platform'
import { boundSlots } from './databases.ts'
import { BASE_VERSION, auditProfile, copyProfile, type ProfileCheck } from '@dsh-cloud/platform/profiles'
import type { DatabaseSlots } from '@dsh-cloud/profile-base'

export interface PreflightReport { ok: boolean; error?: string; slots?: DatabaseSlots; logs: { level: string; message: string }[] }
function install(dir: string): Promise<{ log: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile'], {
      cwd: dir, shell: process.platform === 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let log = ''
    child.stdout.on('data', chunk => { log += chunk })
    child.stderr.on('data', chunk => { log += chunk })
    const timer = setTimeout(() => child.kill(), 300_000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => { clearTimeout(timer); resolve({ log, code }) })
  })
}

function preflight(dir: string): Promise<PreflightReport> {
  return new Promise((resolve, reject) => {
    const child = fork(new URL('../../agent-worker/preflight.ts', import.meta.url), [dir], {
      windowsHide: true, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      // Preflight never receives production connection strings or secrets.
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SystemRoot|WINDIR|TEMP|TMP|HOME|USERPROFILE)$/i.test(key))),
    })
    let report: PreflightReport | undefined
    let output = ''
    child.stdout?.on('data', chunk => { output += chunk })
    child.stderr?.on('data', chunk => { output += chunk })
    child.on('message', value => { report = value as PreflightReport })
    const timer = setTimeout(() => child.kill(), 60_000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', code => {
      clearTimeout(timer)
      resolve(report && code === 0 ? report : { ok: false, error: report?.error ?? `Preflight exited ${code}: ${output}`, logs: report?.logs ?? [] })
    })
  })
}

export class VersionService {
  private readonly db: DatabaseAccess
  private readonly root: string
  constructor(db: DatabaseAccess, root: string) { this.db = db; this.root = resolve(root) }

  async activate(agentId: string, versionId: string) {
    await this.db.transaction(async m => {
      await lockAgent(m, agentId)
      const version = await m.getRepository(VersionEntity).findOneBy({ id: versionId, agent_id: agentId, status: 'ready' })
      if (!version) throw new PlatformError(409, 'Version is not ready')
      const bound = await boundSlots(m, agentId)
      const missing = Object.keys(JSON.parse(version.databases)).find(slot => !bound.some(row => row.slot === slot))
      if (missing) throw new PlatformError(409, `Database slot is not bound: ${missing}`)
      await m.getRepository(AgentEntity).update({ id: agentId }, { active_version_id: versionId })
    })
  }

  async upload(agentId: string, archive: Buffer, summary?: string) {
    const start = Date.now()
    const row: VersionRow = { id: randomUUID(), agent_id: agentId, artifact_path: '', base_version: BASE_VERSION,
      summary: summary ?? null, archive_size: archive.length, archive_sha256: createHash('sha256').update(archive).digest('hex'),
      status: 'building', databases: '{}', preflight_report: null, created_at: Date.now() }
    await this.db.transaction(async m => {
      await requireAgent(m, agentId)
      await m.getRepository(VersionEntity).insert(row)
    })
    const artifact = join(this.root, agentId, row.id)
    const staging = await mkdtemp(join(tmpdir(), 'dsh-build-'))
    let buildLog = ''
    let ready = false
    let stage = 'unpack'
    const checks: ProfileCheck[] = []
    let report: PreflightReport = { ok: false, logs: [] }
    try {
      await mkdir(artifact, { recursive: true })
      const tarball = join(staging, 'profile.tgz')
      await writeFile(tarball, archive)
      await extract({ file: tarball, cwd: artifact, strict: true, filter: (_path, entry) => {
        if (entry.type !== 'File' && entry.type !== 'Directory') throw new Error('Profile archives may only contain files and directories')
        if (entry.path.split('/').some(part => ['node_modules', '.git'].includes(part))) return false
        return true
      } })
      stage = 'audit'
      const audit = await auditProfile(artifact)
      checks.push(...audit.checks)
      report.slots = audit.profile?.slots
      const boot: ProfileCheck = { id: 'ephemeral_boot', title: '隔离子进程临时库启动审计', status: 'skipped', detail: '尚未启动' }
      checks.push(boot)
      const failed = checks.filter(c => c.status === 'failed')
      if (failed.length) throw new Error(failed.map(c => c.detail).join('\n'))
      stage = 'install'
      const installed = await install(artifact)
      buildLog = installed.log
      if (installed.code !== 0) throw new Error(`Profile install failed (${installed.code})`)
      const runtimeDir = join(staging, 'profile')
      await copyProfile(artifact, runtimeDir)
      stage = 'boot'
      const started = Date.now()
      report = { ...report, ...await preflight(runtimeDir) }
      boot.status = report.ok ? 'passed' : 'failed'
      boot.detail = report.error ?? `隔离启动通过，未连接业务库（${Date.now() - started}ms）`
    } catch (error) {
      report.error = error instanceof Error ? error.message : String(error)
      const boot = checks.find(c => c.id === 'ephemeral_boot')
      if (boot) {
        boot.status = stage === 'boot' ? 'failed' : 'skipped'
        boot.detail = stage === 'boot' ? report.error : '前置步骤失败'
      }
    }
    try {
      await this.db.transaction(m => m.getRepository(VersionEntity).update({ id: row.id }, { artifact_path: report.ok ? artifact : '', status: report.ok ? 'ready' : 'failed',
        databases: JSON.stringify(report.slots ?? {}), preflight_report: JSON.stringify({
          ...report, stage: report.ok ? 'ready' : stage, checks, buildLog, durationMs: Date.now() - start,
        }) }))
      ready = report.ok
    } finally {
      await rm(staging, { recursive: true, force: true })
      if (!ready) await rm(artifact, { recursive: true, force: true })
    }
    return row.id
  }
}
