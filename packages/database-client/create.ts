import 'reflect-metadata'
import { DataSource } from 'typeorm'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { postgres } from './drivers/postgres.ts'
import { mysql } from './drivers/mysql.ts'
import { sqlite } from './drivers/sqlite.ts'
import type { DatabaseClient, DatabaseConfig, DatabaseModels, DatabaseOptions, EntityManager } from './types.ts'

// SQLite has one connection per DataSource. Serialize access across clients opening
// the same file in this process, including reads, so no operation joins another tx.
const sqliteQueues = new Map<string, Promise<unknown>>()
async function exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = sqliteQueues.get(key) ?? Promise.resolve()
  const pending = previous.catch(() => {}).then(work)
  sqliteQueues.set(key, pending)
  try { return await pending } finally { if (sqliteQueues.get(key) === pending) sqliteQueues.delete(key) }
}

export function createDatabase(config: DatabaseConfig, options: DatabaseOptions & { models: DatabaseModels }): Promise<DatabaseClient<EntityManager>>
export function createDatabase(config: DatabaseConfig, options?: DatabaseOptions): Promise<DatabaseClient>
export async function createDatabase(config: DatabaseConfig, { models, readonly = false, probe }: DatabaseOptions = {}): Promise<DatabaseClient | DatabaseClient<EntityManager>> {
  if (config.type !== 'sqlite' && (!config.url || !Number.isInteger(config.poolSize ?? 10) || (config.poolSize ?? 10) < 1)) {
    throw new Error('Database URL and positive integer poolSize are required')
  }
  const options = config.type === 'sqlite' ? sqlite(config.path) : config.type === 'postgres' ? postgres(config) : mysql(config)
  if (probe) Object.assign(options, config.type === 'postgres'
    ? { connectTimeoutMS: 5000, extra: { query_timeout: 5000 } }
    : { connectTimeout: 5000 })
  const source = new DataSource({ ...options, entities: models?.entities ?? [], synchronize: false, logging: false })
  const key = config.type === 'sqlite' ? (config.path === ':memory:' ? `memory:${crypto.randomUUID()}` : resolve(config.path)) : undefined
  const serialize = <T>(work: () => Promise<T>): Promise<T> => key ? exclusive(key, work) : work()
  try {
    await serialize(async () => {
      await source.initialize()
      if (readonly && key) await source.query('PRAGMA query_only = ON')
      if (!models || readonly) return
      if (key) {
        await source.query('PRAGMA foreign_keys = ON')
        await source.query('PRAGMA journal_mode = WAL')
        await source.query('PRAGMA synchronous = FULL')
      }
      const runner = source.createQueryRunner()
      await runner.connect()
      let mysqlLocked = false
      let transaction = false
      try {
        if (config.type === 'postgres') {
          await runner.startTransaction()
          transaction = true
          await runner.query('SELECT pg_advisory_xact_lock(514004)')
        } else if (config.type === 'mysql') {
          const rows = await runner.query("SELECT GET_LOCK('dsh-cloud-schema', 30) AS acquired")
          if (Number(rows[0].acquired) !== 1) throw new Error('Timed out waiting for schema initialization')
          mysqlLocked = true
        } else {
          await runner.query('BEGIN IMMEDIATE')
          transaction = true
          await runner.query('CREATE TABLE IF NOT EXISTS dsh_cloud_sqlite_lock (id INTEGER PRIMARY KEY)')
          await runner.query('INSERT OR IGNORE INTO dsh_cloud_sqlite_lock (id) VALUES (1)')
        }
        await models.initialize(runner)
        if (transaction) {
          if (key) await runner.query('COMMIT')
          else await runner.commitTransaction()
          transaction = false
        }
      } catch (error) {
        if (transaction) {
          try { if (key) await runner.query('ROLLBACK'); else await runner.rollbackTransaction() } catch { /* preserve original error */ }
        }
        throw error
      } finally {
        try { if (mysqlLocked) await runner.query("SELECT RELEASE_LOCK('dsh-cloud-schema')") } finally { await runner.release() }
      }
    })
  } catch (error) {
    if (source.isInitialized) await source.destroy().catch(() => {})
    throw error
  }

  let closing = false
  let closed: Promise<void> | undefined
  const active = new Set<Promise<unknown>>()
  function execute<T>(operation: (manager: EntityManager) => Promise<T>, write: boolean): Promise<T> {
    if (closing) return Promise.reject(new Error('Database client is closing'))
    if (readonly && write) return Promise.reject(new Error('Database slot is read-only'))
    const pending = serialize(async () => {
      // MySQL sets access before BEGIN on the same connection.
      if (readonly && config.type === 'mysql') {
        const runner = source.createQueryRunner()
        try {
          await runner.query('SET TRANSACTION READ ONLY')
          return await runner.manager.transaction(operation)
        } finally { await runner.release() }
      }
      // Only retry SQLite lock acquisition before running the callback.
      for (let attempt = 0; ; attempt++) {
        let entered = false
        try {
          return await source.transaction(key ? 'SERIALIZABLE' : write ? 'READ COMMITTED' : 'REPEATABLE READ', async manager => {
            if (readonly && config.type === 'postgres') await manager.query('SET TRANSACTION READ ONLY')
            if (key && write && models) await manager.query('UPDATE dsh_cloud_sqlite_lock SET id = id WHERE id = 1')
            entered = true
            return operation(manager)
          })
        } catch (error) {
          if (entered || !key || attempt >= 4 || !String(error).includes('SQLITE_BUSY')) throw error
          await delay(20 * (attempt + 1))
        }
      }
    })
    active.add(pending)
    void pending.finally(() => active.delete(pending)).catch(() => {})
    return pending
  }
  const client: DatabaseClient<EntityManager> = {
    type: config.type, readonly,
    query: (sql, params) => execute(manager => manager.query(sql, params), !readonly),
    read: operation => execute(operation, false),
    transaction: operation => execute(operation, true),
    close() {
      closing = true
      return closed ??= (async () => {
        await Promise.allSettled([...active])
        await serialize(() => source.destroy())
      })()
    },
  }
  if (models) return client
  // SQL-only slots expose the transaction's query function, never the underlying pool.
  const sql = (manager: EntityManager) => ({ query: manager.query.bind(manager) })
  return {
    ...client,
    read: fn => client.read(manager => fn(sql(manager))),
    transaction: fn => client.transaction(manager => fn(sql(manager))),
  } satisfies DatabaseClient
}
