import { fork, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { constants, cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { preflightReport } from '@dsh-cloud/contracts/runtime'
import type { RuntimeDriver } from './index.ts'

const copy = (source: string, target: string) => cp(source, target, {
  recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
})

async function workspace(source: string, prefix: string) {
  const home = await mkdtemp(join(tmpdir(), prefix))
  const cwd = join(home, 'profile')
  const clean = () => rm(home, { recursive: true, force: true })
  try { await copy(source, cwd) }
  catch (error) { await clean(); throw error }
  const system = Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SystemRoot|WINDIR)$/i.test(key))
  const env = { ...Object.fromEntries(system), HOME: home, USERPROFILE: home, TMPDIR: home, TEMP: home, TMP: home }
  return { cwd, env, clean }
}

async function collect(child: ChildProcess, timeout: number) {
  let log = ''
  child.stdout!.on('data', chunk => { log += chunk })
  child.stderr!.on('data', chunk => { log += chunk })
  const deadline = setTimeout(() => child.kill('SIGKILL'), timeout)
  try {
    const [code] = await once(child, 'close')
    return { code: code as number | null, log }
  } finally { clearTimeout(deadline) }
}

export const processDriver: RuntimeDriver = {
  endpoint(value = 'ws://127.0.0.1:0/runtime') {
    const url = URL.parse(value)
    if (!url || url.protocol !== 'ws:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash) {
      throw new Error('RUNTIME_CALLBACK_URL must be a loopback ws:// URL for the process driver')
    }
    return {
      listen: { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 80), path: url.pathname },
      callbackURL(port) {
        url.port = String(port)
        return url.href
      },
    }
  },

  async install(source, artifact) {
    const { cwd, env, clean } = await workspace(source, 'dsh-install-')
    try {
      const windows = process.platform === 'win32'
      const child = spawn(windows ? 'pnpm.cmd' : 'pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile'], {
        cwd, env, shell: windows, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      })
      const result = await collect(child, 300_000)
      if (result.code === 0) await copy(cwd, artifact)
      return result
    } finally { await clean() }
  },

  async preflight(artifact) {
    const { cwd, env, clean } = await workspace(artifact, 'dsh-preflight-')
    try {
      const child = fork(new URL('../../apps/agent-runtime/preflight.ts', import.meta.url), [], { cwd, env, execArgv: [], silent: true })
      let payload: unknown
      child.once('message', value => { payload = value })
      const { code, log } = await collect(child, 60_000)
      const report = preflightReport.safeParse(payload).data
      if (code === 0 && report) return report
      return { ok: false, error: report?.error ?? `Preflight exited ${code}: ${log}`, logs: report?.logs ?? [] }
    } finally { await clean() }
  },

  async startRuntime(artifact, { url, token }) {
    const { cwd, env, clean } = await workspace(artifact, 'dsh-runtime-')
    try {
      const child = spawn(process.execPath, [fileURLToPath(new URL('./agent-runtime.ts', import.meta.url))], {
        cwd, env: { ...env, RUNTIME_CALLBACK_URL: url, RUNTIME_TOKEN: token },
        // The Worker handles group signals and drains the queue before stopping its child.
        detached: true, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'],
      })
      await once(child, 'spawn')
      const exited = once(child, 'exit').then(() => {})
      return {
        exited,
        async stop() {
          child.kill()
          const deadline = setTimeout(() => child.kill('SIGKILL'), 5000)
          try { await exited } finally { clearTimeout(deadline); await clean() }
        },
      }
    } catch (error) { await clean(); throw error }
  },
}
