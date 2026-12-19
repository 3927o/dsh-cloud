import { addAbortListener } from 'node:events'
import { WebSocket } from 'ws'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { AgentExecution } from '@dsh-cloud/contracts'
import { runtimeMessage, type AgentExecutor, type AgentRuntimeEvent, type CredentialAccess,
  type CredentialRequest, type RuntimeMessage, type WorkerMessage } from '@dsh-cloud/contracts/runtime'
import { ModelCredentialError } from '@dsh-cloud/platform'
import { CredentialDenied, type RuntimeCredentials } from './credentials.ts'

type Execution = PromiseWithResolvers<'completed' | 'cancelled'> & { onEvent(event: AgentRuntimeEvent): void }

/** One instance per launch. Run IDs and pending mutation callbacks never cross sockets. */
export class RuntimeChannel implements AgentExecutor {
  private socket?: WebSocket
  private readonly credentials: CredentialAccess
  private readonly writes = new AbortController()
  private readonly started = Promise.withResolvers<void>()
  private readonly ended = Promise.withResolvers<Error>()
  private readonly executions = new Map<string, Execution>()
  private readonly mutations = new Map<number, PromiseWithResolvers<CredentialRecord | undefined>>()
  private readonly requests = new Set<Promise<void>>()
  private lastRequest = 0
  private failure?: Error
  readonly ready = this.started.promise
  readonly closed = this.ended.promise

  constructor(credentials: RuntimeCredentials, agentId: string) {
    this.credentials = credentials.forAgent(agentId, this.writes.signal)
  }

  get disconnected() { return !!this.failure }

  attach(socket: WebSocket) {
    this.socket = socket
    socket.on('error', () => this.close(new Error('Runtime connection error')))
    socket.once('close', () => this.close(new Error('Runtime disconnected')))
    socket.on('message', data => {
      try { this.receive(runtimeMessage.parse(JSON.parse(data.toString()))) }
      catch { this.close(new Error('Invalid Runtime message')) }
    })
  }

  close(error: Error) {
    if (this.failure) return
    this.failure = error
    this.writes.abort(error)
    this.socket?.terminate()
    for (const execution of this.executions.values()) execution.reject(error)
    this.executions.clear()
    this.ended.resolve(error)
  }

  // A disconnected Runtime can still be refreshing an external credential until the process exits.
  exited(error = new Error('Runtime exited')) {
    this.close(error)
    for (const mutation of this.mutations.values()) mutation.reject(this.failure)
    this.mutations.clear()
  }

  async drain() {
    this.writes.abort(new CredentialDenied('Runtime is stopping'))
    await Promise.race([this.settled(), this.closed])
  }

  async settled() { await Promise.all(this.requests) }

  private send(message: WorkerMessage) {
    if (this.failure) throw this.failure
    this.socket!.send(JSON.stringify(message))
  }

  async execute(run: AgentExecution, signal: AbortSignal, onEvent: (event: AgentRuntimeEvent) => void) {
    signal.throwIfAborted()
    this.send({ type: 'run.start', run })
    const result = Promise.withResolvers<'completed' | 'cancelled'>()
    this.executions.set(run.id, { ...result, onEvent })
    using cancel = addAbortListener(signal, () => {
      if (this.executions.has(run.id)) this.send({ type: 'run.cancel', runId: run.id })
    })
    return await result.promise
  }

  private receive(message: RuntimeMessage) {
    if (this.failure) return
    if (message.type === 'ready') return this.started.resolve()
    if (message.type === 'credentials.request') {
      if (message.id <= this.lastRequest) throw new Error('Duplicate request')
      this.lastRequest = message.id
      const task = this.respond(message.id, message.request)
      this.requests.add(task)
      void task.finally(() => this.requests.delete(task))
      return
    }
    if (message.type === 'credentials.changed') {
      const mutation = this.mutations.get(message.id)
      if (!mutation) throw new Error('Unknown mutation')
      this.mutations.delete(message.id)
      mutation.resolve(message.aborted ? undefined : message.record)
      return
    }
    const run = this.executions.get(message.runId)
    if (!run) throw new Error('Unknown Run')
    if (message.type === 'run.event') return run.onEvent(message.event)
    this.executions.delete(message.runId)
    if (message.type === 'run.error') run.reject(new Error(message.error))
    else run.resolve(message.status)
  }

  private invoke(id: number, request: CredentialRequest) {
    switch (request.method) {
      case 'resolve': return this.credentials.resolve(request.ref)
      case 'listRecords': return this.credentials.listRecords()
      case 'readRecord': return this.credentials.readRecord(request.key)
      case 'deleteRecord': return this.credentials.deleteRecord(request.key)
      case 'modifyRecord': return this.credentials.modifyRecord(request.key, current => {
        const callback = Promise.withResolvers<CredentialRecord | undefined>()
        this.send({ type: 'credentials.mutate', id, current })
        this.mutations.set(id, callback)
        return callback.promise
      })
    }
  }

  private async respond(id: number, request: CredentialRequest) {
    try {
      const value = await this.invoke(id, request)
      this.send({ type: 'credentials.result', id, value })
    } catch (error) {
      if (this.failure) return
      const safe = error instanceof CredentialDenied || error instanceof ModelCredentialError
      if (!safe) console.error('[Worker] Credential operation failed', request.method)
      this.send({ type: 'credentials.result', id, error: safe ? error.message : '凭据操作失败，请稍后重试。' })
    }
  }
}
