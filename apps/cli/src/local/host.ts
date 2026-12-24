import { randomUUID } from 'node:crypto'
import { execFile, fork, type ChildProcess } from 'node:child_process'
import { addAbortListener } from 'node:events'
import { join } from 'node:path'
import type { AgentExecution } from '@dsh-cloud/contracts'
import { runtimeMessage, type AgentRuntimeEvent } from '@dsh-cloud/contracts/runtime'
import type { Inventory, ToolReply } from '@dsh-cloud/contracts/workbench'
import type { CredentialCall } from '@dsh-cloud/runtime/channel'
import type { LocalSettings } from './settings.ts'
import type { FromHost, FromRuntime } from './runtime.ts'

type CredentialChange = Extract<CredentialCall, { type: 'credentials.changed' }>
type Execution = PromiseWithResolvers<'completed' | 'cancelled'> & { event: (event: AgentRuntimeEvent) => void }

function killRuntime(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    execFile(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
      { windowsHide: true, timeout: 2000 }, error => { if (error) child.kill('SIGKILL') })
  } else child.kill('SIGKILL')
}

export class LocalRuntime {
  readonly id = randomUUID()
  readonly dependencies = new Set<string>()
  inventory?: Inventory
  private readonly tools = new Map<string, PromiseWithResolvers<ToolReply>>()
  private readonly child: ChildProcess
  private readonly exited: Promise<void>
  private readonly runs = new Map<string, Execution>()
  private readonly settings: LocalSettings
  private readonly changes = new Map<number, PromiseWithResolvers<CredentialChange>>()
  private readonly stopped = new AbortController()
  private readonly stop: (error?: Error) => void
  private closing = false

  constructor(dir: string, settings: LocalSettings, log: (message: string) => void, changed: () => void) {
    this.settings = settings
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(PATH|PATHEXT|SystemRoot|WINDIR|LANG|TZ|TMPDIR|TEMP|TMP)$/i.test(name)))
    const child = this.child = fork(join(import.meta.dirname, 'host/runtime.js'), [], {
      cwd: dir, env, execArgv: [], silent: true, detached: true,
    })
    for (const stream of [child.stdout!, child.stderr!]) stream.setEncoding('utf8').on('data', log)
    const deadline = setTimeout(() => this.stop(new Error('Runtime 启动超过 60 秒，请检查插件初始化。')), 60_000)
    this.stop = (error = new Error('Runtime 已关闭。')) => {
      if (this.stopped.signal.aborted) return
      clearTimeout(deadline)
      this.stopped.abort(error)
      this.inventory = undefined
      for (const request of [...this.tools.values(), ...this.runs.values(), ...this.changes.values()]) request.reject(error)
      killRuntime(child)
      if (!this.closing) changed()
    }
    child.on('message', (message: FromRuntime) => {
      if (this.stopped.signal.aborted) return
      try {
        if (message.type === 'boot.error') return this.stop(new Error(message.error))
        if (message.type === 'disposed') return this.stop()
        if (message.type === 'dependency') return this.dependencies.add(message.file)
        if (message.type === 'inventory') {
          clearTimeout(deadline)
          this.inventory = message.inventory
          changed()
        } else this.receive(message)
      } catch (error) { this.stop(error as Error) }
    })
    child.on('error', this.stop)
    child.once('disconnect', () => this.stop(new Error('Runtime 连接已断开。')))
    this.exited = new Promise(resolve => {
      const pid = child.pid
      if (!pid) return child.once('error', () => resolve())
      child.once('exit', (code, signal) => {
        // On macOS the group leader may still be a zombie at IPC disconnect.
        if (process.platform !== 'win32') {
          try { process.kill(-pid, 'SIGKILL') }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
        }
        // A helper can keep inherited pipes open long after the Runtime exits.
        child.stdout!.destroy()
        child.stderr!.destroy()
        this.stop(new Error('Runtime 已退出（' + (signal ?? code) + '）'))
        resolve()
      })
    })
  }

  get error(): string | undefined { return this.stopped.signal.reason?.message }

  private send(message: FromHost) {
    if (this.child.connected) this.child.send(message)
  }

  private requireConnection() {
    this.stopped.signal.throwIfAborted()
    if (this.closing || !this.child.connected) throw new Error('Runtime 连接已断开。')
  }

  async execute(run: AgentExecution, signal: AbortSignal, event: Execution['event']) {
    signal.throwIfAborted()
    this.requireConnection()
    const task = Promise.withResolvers<'completed' | 'cancelled'>()
    this.runs.set(run.id, { ...task, event })
    using cancel = addAbortListener(signal, () => this.send({ type: 'run.cancel', runId: run.id }))
    try {
      this.send({ type: 'run.start', run })
      return await task.promise
    } finally { this.runs.delete(run.id) }
  }

  async tool(request: string, name: string, args: Record<string, unknown>) {
    this.requireConnection()
    const task = Promise.withResolvers<ToolReply>()
    this.tools.set(request, task)
    try {
      this.send({ type: 'tool', request, name, args })
      return await task.promise
    } finally { this.tools.delete(request) }
  }

  private receive(raw: FromRuntime) {
    if (raw.type === 'tool.result') return this.tools.get(raw.request)?.resolve(raw.reply)
    const message = runtimeMessage.parse(raw)
    switch (message.type) {
      case 'credentials.changed': return this.changes.get(message.id)?.resolve(message)
      case 'credentials.request': return void this.credentials(message)
      case 'run.event': return this.runs.get(message.runId)?.event(message.event)
      case 'run.end': return this.runs.get(message.runId)?.resolve(message.status)
      case 'run.error': return this.runs.get(message.runId)?.reject(new Error(message.error))
    }
  }

  private async credentials({ id, request }: Extract<CredentialCall, { type: 'credentials.request' }>) {
    try {
      const value = await this.settings.credential(request, this.stopped.signal, async current => {
        this.requireConnection()
        const change = Promise.withResolvers<CredentialChange>()
        this.changes.set(id, change)
        try {
          this.send({ type: 'credentials.mutate', id, current })
          const result = await change.promise
          return result.aborted ? undefined : result.record
        } finally { this.changes.delete(id) }
      })
      this.send({ type: 'credentials.result', id, value })
    } catch (error) {
      this.send({ type: 'credentials.result', id, error: (error as Error).message })
    }
  }

  async close() {
    if (this.closing || this.stopped.signal.aborted) return this.exited
    this.closing = true
    if (this.inventory) this.send({ type: 'shutdown' })
    else this.stop()
    const timeout = setTimeout(this.stop, 5000)
    try { await this.exited } finally { clearTimeout(timeout) }
  }
}
