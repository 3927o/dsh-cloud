import { Service, type Context } from '@deepseek-ai/cordis'
import { DatabasePool, type DatabaseConfig, type DatabaseModels, type DatabaseRegistry } from '@dsh-cloud/database-client'
import type { Database } from '@dsh-cloud/profile-base'
import type { DatabaseCredential } from '@dsh-cloud/platform'

export class DatabaseService extends Service {
  private readonly handle: (name: string) => Database
  constructor(ctx: Context, handle: (name: string) => Database) {
    super(ctx, 'databases')
    this.handle = handle
  }
  get(name: string) { return this.handle(name) }
}

// A plugin can keep its handle across Runs. Only acquire() pins a particular target.
export function mountDatabases(ctx: Context, drivers: DatabaseRegistry,
  resolve: (name: string) => Promise<DatabaseCredential>, models?: (config: DatabaseConfig) => DatabaseModels) {
  const pool = new DatabasePool(drivers, models)
  ctx.effect(() => () => pool.close(), 'close database pool')
  new DatabaseService(ctx, name => ({
    acquire: async () => pool.acquire(await resolve(name)),
    query: async (sql, params) => pool.use(await resolve(name), db => db.query(sql, params)),
    read: async fn => pool.use(await resolve(name), db => db.read(fn)),
    transaction: async fn => pool.use(await resolve(name), db => db.transaction(fn)),
  }))
}

export function preflightDatabases(ctx: Context) {
  new DatabaseService(ctx, name => {
    const unavailable = async () => { throw new Error(`预检期间不能访问数据库：${name}`) }
    return { acquire: unavailable, query: unavailable, read: unavailable, transaction: unavailable }
  })
}
