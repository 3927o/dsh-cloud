import { createHash } from 'node:crypto'
import type { DatabaseRegistry } from './registry.ts'
import type { DatabaseClient, DatabaseConfig, DatabaseConnection, DatabaseModels, DatabaseOptions, DatabaseQuery, EntityManager } from './types.ts'

interface Target extends Pick<DatabaseOptions, 'probe'> { config: DatabaseConfig; readonly: boolean }
interface Entry {
  client: Promise<DatabaseClient>
  users: number
  timer?: NodeJS.Timeout
}

function sqlConnection(client: DatabaseClient): DatabaseConnection {
  const { type, readonly, query } = client
  const sql = (manager: EntityManager): DatabaseQuery => ({
    type,
    query: (text, params) => manager.query(text, params),
    execute: async (text, params) => (await manager.queryRunner!.query(text, params, true)).affected ?? 0,
  })
  return {
    type, readonly, query,
    read: fn => client.read(manager => fn(sql(manager))),
    transaction: fn => client.transaction(manager => fn(sql(manager))),
  }
}

/** One cache per model set. A lease pins the target, not a physical driver connection. */
export class DatabasePool {
  private readonly entries = new Map<string, Entry>()
  private readonly drivers: DatabaseRegistry
  private readonly models?: (config: DatabaseConfig) => DatabaseModels
  private closed = false

  constructor(drivers: DatabaseRegistry, models?: (config: DatabaseConfig) => DatabaseModels) {
    this.drivers = drivers
    this.models = models
  }

  async acquire(target: Target): Promise<DatabaseConnection & { release(): void }> {
    if (this.closed) throw new Error('Database pool is closing')
    const { config, readonly, probe = false } = target
    const resolved = this.drivers.resolve(config)
    const key = createHash('sha256').update(JSON.stringify([config.type, ...resolved.key, readonly, probe])).digest('hex')
    let entry = this.entries.get(key)
    if (!entry) {
      const client = resolved.open({ readonly, probe, models: this.models?.(config) })
      entry = { client, users: 0 }
      this.entries.set(key, entry)
      client.catch(() => this.entries.delete(key))
    }
    clearTimeout(entry.timer)
    entry.users++
    const client = await entry.client
    let released = false
    const release = () => {
      if (released) return
      released = true
      if (--entry.users || this.closed) return
      entry.timer = setTimeout(() => {
        this.entries.delete(key)
        void client.close().catch(error => console.warn('Idle database close failed', error))
      }, 60_000).unref()
    }
    return { ...sqlConnection(client), release }
  }

  async use<T>(target: Target, fn: (db: DatabaseConnection) => Promise<T>): Promise<T> {
    const db = await this.acquire(target)
    try { return await fn(db) } finally { db.release() }
  }

  async close() {
    this.closed = true
    const pending = Array.from(this.entries.values(), entry => {
      clearTimeout(entry.timer)
      // acquire reports initialization failures. Only successfully opened clients need closing.
      return entry.client.then(client => client.close(), () => undefined)
    })
    this.entries.clear()
    await Promise.all(pending)
  }
}
