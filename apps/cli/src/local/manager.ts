import { randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { PROFILE_COMPATIBILITY_FILENAME, PROFILE_PATCH_FILENAME } from '@deepseek-ai/dsh-app-boot'
import type { TerminalRunStatus } from '@dsh-cloud/contracts'
import type { AgentRuntimeEvent } from '@dsh-cloud/contracts/runtime'
import type { LocalState, WorkbenchEvent, WorkbenchInput } from '@dsh-cloud/contracts/workbench'
import { PlatformError } from '@dsh-cloud/platform'
import type { History } from './history.ts'
import { LocalRuntime } from './host.ts'
import type { LocalSettings } from './settings.ts'

type Notify = (event: WorkbenchEvent) => void
type ActiveRun = { id: string; text: string }
type Job = { controller: AbortController; run?: ActiveRun }

const profileFiles = new Set(['package.json', PROFILE_PATCH_FILENAME, PROFILE_COMPATIBILITY_FILENAME])

export class RuntimeManager {
  private host?: LocalRuntime
  private readonly watcher: FSWatcher
  private timer?: NodeJS.Timeout
  private pending = true
  private closed = false
  private readonly jobs = new Map<string, Job>()
  private readonly drained = Promise.withResolvers<void>()
  private startError?: string
  private readonly logs: string[] = []
  private readonly start: () => LocalRuntime
  private readonly notify: Notify
  private readonly history: History

  constructor(dir: string, settings: LocalSettings, history: History, notify: Notify) {
    this.history = history
    this.notify = notify
    let lastReady: Set<string> | undefined
    this.start = () => new LocalRuntime(dir, settings, message => {
      this.logs.push(message.trimEnd().slice(-8192))
      if (this.logs.length > 200) this.logs.shift()
      notify({ type: 'state' })
    }, () => {
      // A failed boot may never reach the missing import. Keep watching the last working set.
      if (this.host?.inventory) lastReady = this.host.dependencies
      notify({ type: 'state' })
    })
    this.watcher = watch(dir, { recursive: true }, (_, file) => {
      if (!file || /(^|[/\\])(\.dsh-cloud|\.git|node_modules)([/\\]|$)/.test(file)) return
      if (!profileFiles.has(file) && !lastReady?.has(file) && !this.host?.dependencies.has(file)) return
      this.pending = true
      clearTimeout(this.timer)
      this.timer = setTimeout(() => { this.timer = undefined; void this.reload() }, 180)
      notify({ type: 'state' })
    })
    void this.reload()
  }

  state() {
    const error = this.pending ? undefined : this.startError ?? this.host?.error
    const status: LocalState['status'] = this.pending ? 'pending' : error ? 'error' : this.host?.inventory ? 'ready' : 'loading'
    return { status, error, logs: this.logs, ...(this.host?.inventory ?? { plugins: [], tools: [] }) }
  }

  private async reload() {
    if (this.closed || !this.pending || this.jobs.size || this.timer) return
    // Startup is interruptible. Only admitted jobs can keep an old process alive.
    await this.host?.close()
    if (this.closed || !this.pending || this.timer) return
    this.pending = false
    this.startError = undefined
    this.host = undefined
    try { this.host = this.start() }
    catch (error) { this.startError = (error as Error).message }
    this.notify({ type: 'state' })
  }

  private async use<T>(id: string, execute: (host: LocalRuntime, job: Job) => Promise<T>) {
    if (this.closed || this.pending || !this.host?.inventory) throw new PlatformError(409, 'Runtime 尚未就绪，请查看插件与日志。')
    const job = { controller: new AbortController() }
    this.jobs.set(id, job)
    try { return await execute(this.host, job) }
    finally {
      this.jobs.delete(id)
      if (this.closed && !this.jobs.size) this.drained.resolve()
      void this.reload()
    }
  }

  tool({ name, args }: WorkbenchInput['tool']) {
    const request = randomUUID()
    return this.use(request, host => host.tool(request, name, args))
  }

  cancel({ sessionId, runId }: WorkbenchInput['cancel']) {
    const job = this.jobs.get(sessionId)
    if (job?.run?.id !== runId) throw new PlatformError(409, '此会话当前没有在执行这一轮。')
    job.controller.abort()
  }

  activeRun(sessionId: string) { return this.jobs.get(sessionId)?.run }

  submit(input: WorkbenchInput['run' | 'rerun'], accepted?: (sessionId: string) => void) {
    if (this.jobs.has(input.sessionId)) throw new PlatformError(409, '当前会话正在执行。')
    const sessionId = 'runId' in input ? randomUUID() : input.sessionId
    return this.use(sessionId, async (host, job) => {
      const run = await this.history.begin(sessionId, host.id, input)
      const active = { id: run.id, text: '' }
      job.run = active
      const { signal } = job.controller
      this.notify({ type: 'state', sessionId })
      accepted?.(sessionId)
      const emit = (event: AgentRuntimeEvent) => this.forward(sessionId, active, event)
      let status: TerminalRunStatus
      let error: string | null = null
      try { status = await host.execute(run, signal, emit) }
      catch (cause) {
        status = signal.aborted ? 'cancelled' : 'failed'
        if (!signal.aborted) error = (cause as Error).message
      }
      this.history.finish(sessionId, status, error)
      this.notify({ type: 'state', sessionId })
      return { id: run.id }
    })
  }

  private forward(sessionId: string, active: ActiveRun, message: AgentRuntimeEvent) {
    const runId = active.id
    if (message.type === 'session') return this.notify({ type: 'event', sessionId, runId, event: message.event })
    const { frame } = message
    if (frame.type === 'start') {
      active.text = ''
      this.notify({ type: 'stream', sessionId, runId, delta: '', reset: true })
    } else if (frame.type === 'chunk' && frame.chunk.type === 'text-delta') {
      const delta = frame.chunk.text
      active.text += delta
      this.notify({ type: 'stream', sessionId, runId, delta })
    }
  }

  async close() {
    this.closed = true
    this.watcher.close()
    clearTimeout(this.timer)
    for (const job of this.jobs.values()) job.controller.abort()
    await this.host?.close()
    if (this.jobs.size) await this.drained.promise
  }
}
