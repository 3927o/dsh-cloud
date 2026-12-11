import { fork, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { extract } from 'tar'
import type { PlatformStore } from '@dsh-cloud/platform'
import { BASE_VERSION, inspectProfile, copyProfile } from '@dsh-cloud/platform/profiles'
import type { DatabaseSlots } from '@dsh-cloud/profile-base'

export interface PreflightReport { ok: boolean; error?: string; slots?: DatabaseSlots; logs: { level: string; message: string }[] }
function install(dir: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile'], {
      cwd: dir, shell: process.platform === 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let log = ''
    child.stdout.on('data', chunk => { log += chunk })
    child.stderr.on('data', chunk => { log += chunk })
    const timer = setTimeout(() => child.kill(), 300_000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve(log) : reject(new Error(`Profile install failed (${code}): ${log}`)) })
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

  async upload(agentId: string, archive: Buffer) {
    await this.store.requireAgent(agentId)
    const row = await this.store.createVersion(agentId, '', BASE_VERSION)
    const artifact = join(this.root, agentId, row.id)
    const staging = await mkdtemp(join(tmpdir(), 'dsh-build-'))
    let buildLog = ''
    let ready = false
    try {
      await mkdir(artifact, { recursive: true })
      const tarball = join(staging, 'profile.tgz')
      await writeFile(tarball, archive)
      await extract({ file: tarball, cwd: artifact, strict: true, filter: (_path, entry) => {
        if (entry.type !== 'File' && entry.type !== 'Directory') throw new Error('Profile archives may only contain files and directories')
        if (entry.path.split('/').some(part => ['node_modules', '.git'].includes(part))) return false
        return true
      } })
      await readFile(join(artifact, 'package.json'))
      await inspectProfile(artifact)
      buildLog = await install(artifact)
      const runtimeDir = join(staging, 'profile')
      await copyProfile(artifact, runtimeDir)
      const report = await preflight(runtimeDir)
      await this.store.updateVersion(row.id, { artifact_path: report.ok ? artifact : '', status: report.ok ? 'ready' : 'failed',
        databases: JSON.stringify(report.slots ?? {}), preflight_report: JSON.stringify({ ...report, buildLog }) })
      ready = report.ok
    } catch (error) {
      await this.store.updateVersion(row.id, { artifact_path: '', status: 'failed',
        preflight_report: JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error), buildLog }) })
    } finally {
      await rm(staging, { recursive: true, force: true })
      if (!ready) await rm(artifact, { recursive: true, force: true })
    }
    return this.store.version(agentId, row.id)
  }
}
