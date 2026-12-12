import { Service, type Context } from '@deepseek-ai/cordis'
import { openBusinessDatabase, type ServerDatabaseConfig } from '@dsh-cloud/database-client'
import type { BusinessDatabase } from '@dsh-cloud/profile-base'

export type DatabaseBindings = Record<string, { config: ServerDatabaseConfig; readonly: boolean }>

export default class PlatformDatabases extends Service {
  private readonly databases: Map<string, BusinessDatabase>
  constructor(ctx: Context, databases: Map<string, BusinessDatabase>) {
    super(ctx, 'databases'); this.databases = databases
  }
  get(slot: string): BusinessDatabase {
    const db = this.databases.get(slot)
    if (!db) throw new Error(`Database slot is not declared: ${slot}`)
    return db
  }
}

/** Also usable as a local host plugin through bootProfile patches. */
export async function mountDatabases(ctx: Context, bindings: DatabaseBindings) {
  const databases = new Map<string, BusinessDatabase>()
  for (const [slot, binding] of Object.entries(bindings)) {
    const client = await openBusinessDatabase(binding.config, binding.readonly)
    ctx.effect(() => () => client.close(), `close database ${slot}`)
    databases.set(slot, { type: client.type, readonly: client.readonly, query: client.query, transaction: client.transaction })
  }
  await ctx.plugin(PlatformDatabases, databases)
}
