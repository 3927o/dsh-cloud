import type { Context } from '@deepseek-ai/cordis'
import type { Database } from '@dsh-cloud/profile-base'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import {
  SessionHandleClosedError, SessionPersistence, SessionPersistenceNotFoundError,
  type SessionAccess, type SessionHandle,
  type SessionPersistenceCreateOptions, type SessionPersistenceOpenOptions,
  type SessionPersistenceStatOptions, type SessionPersistenceListOptions,
} from '@deepseek-ai/dsh-session-persistence'
import { SessionStore, WRITER_LEASE_MS } from './session-store.ts'
import { DatabaseSessionHandle } from './session-handle.ts'

interface SessionScope {
  has(id: string): Promise<boolean>
  ids(): Promise<string[]>
}

/** DSH persistence plugin; Agent creation/resume uses this service unchanged. */
export default class DatabaseSessionPersistence extends SessionPersistence {
  static inject = ['databases']
  private readonly scope: SessionScope
  private readonly database: Database
  private readonly handles = new Map<DatabaseSessionHandle, () => void>()
  private readonly writers = new Map<SessionId, DatabaseSessionHandle>()
  private readonly heartbeat: NodeJS.Timeout
  private closing?: Promise<void>
  private readonly opening = new Set<Promise<SessionHandle>>()

  constructor(ctx: Context, scope: SessionScope) {
    super(ctx)
    this.scope = scope
    this.database = ctx.databases.get('sessions')
    ctx.on('session/event', (session, event) => this.writers.get(session.id)?.enqueueLive(event))
    ctx.on('session/flush', session => this.writers.get(session.id)?.flush())
    ctx.on('session/disposed', session => {
      this.writers.get(session.id)?.close().catch(error => ctx.logger.warn(`Database session close failed: ${String(error)}`))
    })
    this.heartbeat = setInterval(() => {
      for (const writer of this.writers.values()) void writer.renewLease().catch(() => {})
    }, WRITER_LEASE_MS / 3)
    this.heartbeat.unref()
    ctx.effect(() => () => this.dispose(), 'Database Session persistence')
  }

  private assertOpen(): void {
    if (this.closing) throw new Error('Database session persistence is shutting down')
  }

  private async requireSession(id: SessionId) {
    if (!await this.scope.has(id)) throw new SessionPersistenceNotFoundError(id)
  }

  private track(pending: Promise<SessionHandle>) {
    this.opening.add(pending)
    void pending.finally(() => this.opening.delete(pending)).catch(() => {})
    return pending
  }

  private async connect(id: SessionId, access: SessionAccess, signal: AbortSignal | undefined,
    operation: (store: SessionStore) => ReturnType<SessionStore['open']>) {
    this.assertOpen()
    signal?.throwIfAborted()
    if (access !== 'read' && access !== 'write') throw new TypeError('Session access must be read or write')
    await this.requireSession(id)
    const connection = await this.database.acquire()
    const store = new SessionStore(connection)
    let handle: DatabaseSessionHandle
    try {
      const { header, inheritedEventCount, token } = await operation(store)
      handle = new DatabaseSessionHandle(store, header, inheritedEventCount, access, token, this)
    } catch (error) {
      connection.release()
      throw error
    }
    this.handles.set(handle, connection.release)
    if (access === 'write') this.writers.set(id, handle)
    // Disposal waits for pending opens, then closes all registered handles.
    this.assertOpen()
    return handle
  }

  create(header: SessionHeader, options?: SessionPersistenceCreateOptions): Promise<SessionHandle> {
    return this.track(this.connect(header.id, 'write', options?.signal, async store => {
      if (options?.parentSource) await this.requireSession(options.parentSource.sessionId)
      return store.create(header, options?.inheritedEventCount, options?.parentSource?.events)
    }))
  }

  open(id: SessionId, access: SessionAccess, options?: SessionPersistenceOpenOptions): Promise<SessionHandle> {
    return this.track(this.connect(id, access, options?.signal, store => store.open(id, access === 'write')))
  }

  async stat(id: SessionId, options?: SessionPersistenceStatOptions) {
    this.assertOpen()
    options?.signal?.throwIfAborted()
    if (await this.scope.has(id)) return new SessionStore(this.database).stat(id)
  }

  async list(options?: SessionPersistenceListOptions) {
    this.assertOpen()
    options?.signal?.throwIfAborted()
    const ids = await this.scope.ids()
    return ids.length ? new SessionStore(this.database).list(ids) : []
  }

  async flush(): Promise<void> {
    this.assertOpen()
    const results = await Promise.allSettled([...this.writers.values()].map(handle => handle.flush()))
    const failures = results.filter(result => result.status === 'rejected' && !(result.reason instanceof SessionHandleClosedError))
      .map(result => (result as PromiseRejectedResult).reason)
    if (failures.length) throw new AggregateError(failures, 'Database session flush failed')
  }

  release(handle: DatabaseSessionHandle): void {
    this.handles.get(handle)?.()
    this.handles.delete(handle)
    if (this.writers.get(handle.id) === handle) this.writers.delete(handle.id)
  }

  reportFailure(id: SessionId, error: unknown): void {
    this.ctx.logger.warn(`Database persistence for session "${id}" failed: ${String(error)}`)
    // Stop model/tool execution as soon as persistence fails or writer ownership is lost.
    this.ctx.get('agents')?.get(id)?.cancel({ kind: 'hook', reason: 'Session persistence failed' })
  }

  private dispose(): Promise<void> {
    return this.closing ??= (async () => {
      clearInterval(this.heartbeat)
      await Promise.allSettled([...this.opening])
      const results = await Promise.allSettled([...this.handles.keys()].map(handle => handle.close()))
      const failures = results.filter(result => result.status === 'rejected').map(result => (result as PromiseRejectedResult).reason)
      if (failures.length) throw new AggregateError(failures, 'Session disposal failed')
    })()
  }
}
