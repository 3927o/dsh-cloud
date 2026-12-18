import { Service, type Context } from '@deepseek-ai/cordis'
import type { CredentialKey } from '@deepseek-ai/dsh-credentials'
import { DatabasePool, type DatabaseConfig, type DatabaseModels, type DatabaseRegistry } from '@dsh-cloud/database-client'
import type { Database } from '@dsh-cloud/profile-base'
import { databaseCredential } from '@dsh-cloud/platform'

type Slot = ({ credential: CredentialKey; refresh?: boolean } | { config: DatabaseConfig }) & {
  readonly?: boolean
  models?: (config: DatabaseConfig) => DatabaseModels
}

export class DatabaseService extends Service {
  private readonly databases: Map<string, Database>
  constructor(ctx: Context, databases: Map<string, Database>) {
    super(ctx, 'databases')
    this.databases = databases
  }
  get(slot: string) {
    const db = this.databases.get(slot)
    if (!db) throw new Error(`Database slot is not declared: ${slot}`)
    return db
  }
}

async function mount(ctx: Context, drivers: DatabaseRegistry, name: string, slot: Slot): Promise<Database> {
  const pool = new DatabasePool(drivers, slot.models)
  ctx.effect(() => () => pool.close(), `close database ${name}`)
  async function resolve() {
    const binding = 'credential' in slot ? databaseCredential(await ctx.credentials.readRecord(slot.credential)) : slot
    return { config: binding.config, readonly: !!(binding.readonly || slot.readonly) }
  }
  let target = await resolve()
  // Validate credentials and initialize the schema before starting dependent plugins.
  const initial = await pool.acquire(target)
  initial.release()
  const current = async () => {
    if ('credential' in slot && slot.refresh) target = await resolve()
    return target
  }
  return {
    get type() { return target.config.type },
    get readonly() { return target.readonly },
    acquire: async () => pool.acquire(await current()),
    query: async (sql, params) => pool.use(await current(), db => db.query(sql, params)),
    read: async fn => pool.use(await current(), db => db.read(fn)),
    transaction: async fn => pool.use(await current(), db => db.transaction(fn)),
  }
}

export type Bindings = Record<string, Slot>

export async function mountDatabases(ctx: Context, drivers: DatabaseRegistry, bindings: Bindings) {
  const databases = new Map<string, Database>()
  for (const [name, slot] of Object.entries(bindings)) databases.set(name, await mount(ctx, drivers, name, slot))
  new DatabaseService(ctx, databases)
}

// Cordis exposes Fiber.config to other plugins. Keep host dependencies in the closure.
export function createDatabasesPlugin(drivers: DatabaseRegistry, bindings: Bindings) {
  return {
    inject: ['credentials'],
    apply: (ctx: Context) => mountDatabases(ctx, drivers, bindings),
  }
}
