import 'reflect-metadata'
import { DataSource, type DataSourceOptions, type QueryRunner } from 'typeorm'
import type { DatabaseClient, DatabaseConfig, DatabaseModels, DatabaseOptions, EntityManager, ServerDatabaseConfig } from './types.ts'

/** Resolving a target must not open a connection. The pool hashes the key before caching it. */
export interface DatabaseDriver<Type extends DatabaseConfig['type'] = DatabaseConfig['type']> {
  readonly type: Type
  prepare(config: DatabaseConfig & { type: Type }): {
    key: readonly (string | number)[]
    keepAlive?: boolean
    open(options: DatabaseOptions): Promise<DatabaseClient>
  }
}

interface DriverOptions {
  connection: DataSourceOptions
  serialize?<T>(work: () => Promise<T>): Promise<T>
  initialize(runner: QueryRunner, models: DatabaseModels): Promise<void>
  transaction<T>(source: DataSource, write: boolean, operation: (manager: EntityManager) => Promise<T>): Promise<T>
}

/** Derive the cache key and connection settings from the same normalized server address. */
export function serverDriver<Type extends ServerDatabaseConfig['type']>(type: Type,
  configure: (server: { type: Type; url: string; poolSize: number }, options: DatabaseOptions) => DriverOptions,
): DatabaseDriver<Type> {
  return {
    type,
    prepare({ url, poolSize = 10 }) {
      if (!url || !Number.isInteger(poolSize) || poolSize < 1) {
        throw new Error('Database URL and positive integer poolSize are required')
      }
      return {
        key: [url, poolSize],
        open: options => openClient(type, options, configure({ type, url, poolSize }, options)),
      }
    },
  }
}

export async function openClient(type: DatabaseConfig['type'], { models, readonly = false }: DatabaseOptions,
  { connection, serialize = work => work(), initialize, transaction }: DriverOptions): Promise<DatabaseClient> {
  const source = new DataSource({ ...connection, entities: models?.entities ?? [], synchronize: false, logging: false })
  await serialize(async () => {
    await source.initialize()
    if (!models || readonly) return
    try {
      const runner = source.createQueryRunner()
      try {
        await runner.connect()
        await initialize(runner, models)
      } finally { await runner.release() }
    } catch (error) {
      await source.destroy()
      throw error
    }
  })

  let closing: Promise<void> | undefined
  const active = new Set<Promise<unknown>>()
  async function execute<T>(operation: (manager: EntityManager) => Promise<T>, write: boolean): Promise<T> {
    if (closing) throw new Error('Database client is closing')
    if (readonly && write) throw new Error('Database slot is read-only')
    const pending = serialize(() => transaction(source, write, operation))
    active.add(pending)
    try { return await pending } finally { active.delete(pending) }
  }
  return {
    type, readonly,
    query: (text, params) => execute(manager => manager.query(text, params), !readonly),
    read: fn => execute(fn, false),
    transaction: fn => execute(fn, true),
    close() {
      return closing ??= (async () => {
        await Promise.allSettled(active)
        await serialize(() => source.destroy())
      })()
    },
  }
}
