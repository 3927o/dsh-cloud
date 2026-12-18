import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { openClient, type DatabaseDriver, type DatabaseOptions } from '@dsh-cloud/database-client'

const require = createRequire(import.meta.url)

// SQLite has one connection per DataSource. Serialize reads as well as writes across
// all clients of the same file so an operation cannot join another transaction.
const queues = new Map<string, Promise<unknown>>()
async function exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve()
  const pending = previous.then(work, work)
  queues.set(key, pending)
  try { return await pending } finally { if (queues.get(key) === pending) queues.delete(key) }
}

export const sqlite: DatabaseDriver<'sqlite'> = {
  type: 'sqlite',
  prepare({ path }) {
    if (!path.trim()) throw new Error('SQLite path must not be empty')
    const memory = path === ':memory:'
    const database = memory ? path : resolve(path)
    return {
      key: [database],
      // Closing the last connection would discard an in-memory database.
      keepAlive: memory,
      open: options => openSQLite(database, memory ? crypto.randomUUID() : database, options),
    }
  },
}

function openSQLite(database: string, key: string, { models, readonly }: DatabaseOptions) {
  return openClient('sqlite', { models, readonly }, {
    connection: {
      type: 'better-sqlite3', driver: require('better-sqlite3'), database, timeout: 5000,
      prepareDatabase(db) {
        if (readonly) db.pragma('query_only = ON')
      },
    },
    serialize: work => exclusive(key, work),
    async initialize(runner, schema) {
      await runner.query('PRAGMA foreign_keys = ON')
      await runner.query('PRAGMA journal_mode = WAL')
      await runner.query('PRAGMA synchronous = FULL')
      await runner.query('BEGIN IMMEDIATE')
      try {
        await runner.query('CREATE TABLE IF NOT EXISTS dsh_cloud_sqlite_lock (id INTEGER PRIMARY KEY)')
        await runner.query('INSERT OR IGNORE INTO dsh_cloud_sqlite_lock (id) VALUES (1)')
        await schema.initialize(runner)
        await runner.query('COMMIT')
      } catch (error) {
        await runner.query('ROLLBACK')
        throw error
      }
    },
    async transaction(source, write, operation) {
      // Only retry lock acquisition before the caller's operation has run.
      for (let attempt = 0; ; attempt++) {
        let entered = false
        try {
          return await source.transaction('SERIALIZABLE', async manager => {
            if (write && models) await manager.query('UPDATE dsh_cloud_sqlite_lock SET id = id WHERE id = 1')
            entered = true
            return operation(manager)
          })
        } catch (error) {
          if (entered || attempt >= 4 || !String(error).includes('SQLITE_BUSY')) throw error
          await delay(20 * (attempt + 1))
        }
      }
    },
  })
}
