import { createHash } from 'node:crypto'
import { fork, spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { extract } from 'tar'
import type { PlatformStore } from '@dsh-cloud/platform'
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
    const child = fork(new URL('../agent-worker/preflight.ts', import.meta.url), [dir], {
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
  private readonly store: PlatformStore
  private readonly root: string
  constructor(store: PlatformStore, root: string) { this.store = store; this.root = resolve(root) }

  async upload(agentId: string, archive: Buffer, summary?: string) {
    const start = Date.now()
    const row = await this.store.createVersion(agentId, '', BASE_VERSION, { summary, size: archive.length, sha256: createHash('sha256').update(archive).digest('hex') })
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
      await this.store.updateVersion(row.id, { artifact_path: report.ok ? artifact : '', status: report.ok ? 'ready' : 'failed',
        databases: JSON.stringify(report.slots ?? {}), preflight_report: JSON.stringify({
          ...report, stage: report.ok ? 'ready' : stage, checks, buildLog, durationMs: Date.now() - start,
        }) })
      ready = report.ok
    } finally {
      await rm(staging, { recursive: true, force: true })
      if (!ready) await rm(artifact, { recursive: true, force: true })
    }
    return row.id
  }
}
