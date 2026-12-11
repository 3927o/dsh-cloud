import 'reflect-metadata'
import { DataSource } from 'typeorm'
import type { DatabaseConfig } from './types.ts'
import type { BusinessDatabase } from '@dsh-cloud/profile-base'
import { postgres } from './drivers/postgres.ts'
import { mysql } from './drivers/mysql.ts'

/** Business connections never initialize or migrate the platform schema. */
export async function openBusinessDatabase(config: DatabaseConfig, readonly = false): Promise<BusinessDatabase & { close(): Promise<void> }> {
  const options = config.type === 'sqlite'
    ? { type: 'better-sqlite3' as const, database: config.path, readonly, fileMustExist: readonly }
    : config.type === 'postgres' ? postgres(config) : mysql(config)
  const source = await new DataSource({ ...options, entities: [], synchronize: false, logging: false }).initialize()
  let pending = Promise.resolve()
  let closing = false
  const active = new Set<Promise<unknown>>()
  async function execute<T>(fn: (query: BusinessDatabase['query']) => Promise<T>): Promise<T> {
    if (closing) throw new Error('Business database is closing')
    const operation = async () => {
      const runner = source.createQueryRunner()
      await runner.connect()
      try {
        // MySQL applies READ ONLY to the next transaction; PG applies it inside BEGIN.
        if (readonly && config.type === 'mysql') await runner.query('SET TRANSACTION READ ONLY')
        await runner.startTransaction()
        if (readonly && config.type === 'postgres') await runner.query('SET TRANSACTION READ ONLY')
        try {
          const result = await fn(<R>(sql: string, params: unknown[] = []) => runner.query(sql, params) as Promise<R[]>)
          await runner.commitTransaction()
          return result
        } catch (error) { await runner.rollbackTransaction(); throw error }
      } finally { await runner.release() }
    }
    const result = config.type === 'sqlite' ? pending.then(operation) : operation()
    if (config.type === 'sqlite') pending = result.then(() => {}, () => {})
    active.add(result)
    try { return await result } finally { active.delete(result) }
  }
  return {
    type: config.type, readonly,
    query: <T>(sql: string, params?: unknown[]) => execute(query => query<T>(sql, params)),
    transaction: fn => readonly ? Promise.reject(new Error('Database slot is read-only')) : execute(query => fn({ query })),
    async close() { closing = true; await Promise.allSettled([...active]); await source.destroy() },
  }
}
