import { randomUUID } from 'node:crypto'
import type { Inventory, ToolReply } from './protocol.ts'
import { fork, type ChildProcess } from 'node:child_process'
import { addAbortListener, once } from 'node:events'
import { join } from 'node:path'
import type { AgentExecution } from '@dsh-cloud/contracts'
import { runtimeMessage, type AgentRuntimeEvent } from '@dsh-cloud/contracts/runtime'
import type { CredentialCall } from '@dsh-cloud/runtime/channel'
import { isManagedCredential } from '@dsh-cloud/platform'
import type { LocalSettings } from './settings.ts'
import type { FromHost, FromRuntime } from './runtime.ts'

type Execution = PromiseWithResolvers<'completed' | 'cancelled'> & { event: (event: AgentRuntimeEvent) => void }

export class LocalRuntime {
  readonly id = randomUUID()
  inventory: Inventory = { plugins: [], tools: [] }
  private tools = new Map<string, PromiseWithResolvers<ToolReply>>()
  private child: ChildProcess
  private startup = Promise.withResolvers<void>()
  readonly ready = this.startup.promise
  private runs = new Map<string, Execution>()
  private settings: LocalSettings
  private changes = new Map<number, PromiseWithResolvers<Extract<CredentialCall, { type: 'credentials.changed' }>>>()
  private writes = new Map<string, Promise<void>>()
  private stopped = false

  constructor(dir: string, settings: LocalSettings, log: (message: string) => void, crashed: (reason: string) => void) {
    this.settings = settings
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(PATH|PATHEXT|SystemRoot|WINDIR|LANG|TZ|TMPDIR|TEMP|TMP)$/i.test(name)))
    const child = this.child = fork(join(import.meta.dirname, 'host/runtime.js'), [], {
      cwd: dir, env, execArgv: [], silent: true, detached: true,
    })
    for (const stream of [child.stdout!, child.stderr!]) stream.setEncoding('utf8').on('data', log)
    child.on('message', (message: FromRuntime) => {
      try { this.receive(message) }
      catch (error) { this.fail(error as Error, crashed); child.kill('SIGKILL') }
    })
    child.on('error', error => this.fail(error, crashed))
    child.once('exit', (code, signal) => this.fail(new Error('Runtime 已退出（' + (signal ?? code) + '）'), crashed))
  }

  private fail(error: Error, crashed: (reason: string) => void) {
    if (!this.stopped) crashed(error.message)
    this.stopped = true
    this.startup.reject(error)
    for (const request of [...this.tools.values(), ...this.runs.values(), ...this.changes.values()]) request.reject(error)
  }

  private send(message: FromHost) {
    if (this.child.connected) this.child.send(message)
  }

  async execute(run: AgentExecution, signal: AbortSignal, event: Execution['event']) {
    signal.throwIfAborted()
    const task = Promise.withResolvers<'completed' | 'cancelled'>()
    this.runs.set(run.id, { ...task, event })
    using cancel = addAbortListener(signal, () => this.send({ type: 'run.cancel', runId: run.id }))
    this.send({ type: 'run.start', run })
    try { return await task.promise } finally { this.runs.delete(run.id) }
  }

  async tool(name: string, args: Record<string, unknown>) {
    const request = randomUUID()
    const task = Promise.withResolvers<ToolReply>()
    this.tools.set(request, task)
    this.send({ type: 'tool', request, name, args })
    try { return await task.promise } finally { this.tools.delete(request) }
  }

  private receive(raw: FromRuntime) {
    if (raw.type === 'inventory') { this.inventory = raw.inventory; return }
    if (raw.type === 'tool.result') return this.tools.get(raw.request)?.resolve(raw.reply)
    if (raw.type === 'boot.error') return this.startup.reject(new Error(raw.error))
    const message = runtimeMessage.parse(raw)
    switch (message.type) {
      case 'ready': return this.startup.resolve()
      case 'credentials.changed': return this.changes.get(message.id)?.resolve(message)
      case 'credentials.request': return void this.credentials(message)
      case 'run.event': return this.runs.get(message.runId)?.event(message.event)
      case 'run.end': return this.runs.get(message.runId)?.resolve(message.status)
      case 'run.error': return this.runs.get(message.runId)?.reject(new Error(message.error))
    }
  }

  private async credentials({ id, request }: Extract<CredentialCall, { type: 'credentials.request' }>) {
    try {
      let value
      switch (request.method) {
        case 'resolve': value = await this.settings.resolve(request.ref); break
        case 'listRecords': value = this.settings.list(); break
        case 'readRecord': value = this.settings.read(request.key); break
        default: {
          const { key } = request
          if (isManagedCredential(key)) throw new Error('请在开发配置中修改此资源。')
          // Only serialize mutations of the same plugin record. The callback runs in the child.
          const done = Promise.withResolvers<void>()
          const previous = this.writes.get(key)
          this.writes.set(key, done.promise)
          try {
            await previous
            if (this.stopped) return
            if (request.method === 'deleteRecord') this.settings.updateRecord(key)
            else {
              const change = Promise.withResolvers<Extract<CredentialCall, { type: 'credentials.changed' }>>()
              this.changes.set(id, change)
              const current = this.settings.read(key)
              this.send({ type: 'credentials.mutate', id, current })
              const result = await change.promise
              if (!result.aborted && result.record) this.settings.updateRecord(key, result.record)
              value = this.settings.read(key)
            }
          } finally {
            this.changes.delete(id)
            if (this.writes.get(key) === done.promise) this.writes.delete(key)
            done.resolve()
          }
        }
      }
      this.send({ type: 'credentials.result', id, value })
    } catch (error) {
      this.send({ type: 'credentials.result', id, error: (error as Error).message })
    }
  }

  async close() {
    if (this.stopped) return
    this.stopped = true
    const exited = once(this.child, 'exit')
    this.send({ type: 'shutdown' })
    const timeout = setTimeout(() => this.child.kill('SIGKILL'), 5000)
    try { await exited } finally { clearTimeout(timeout) }
  }
}
