import { Service, type Context } from '@deepseek-ai/cordis'
import type { CredentialKey } from '@deepseek-ai/dsh-credentials'
import { createDatabase, type DatabaseConfig, type DatabaseModels } from '@dsh-cloud/database-client'
import type { Database } from '@dsh-cloud/profile-base'
import { databaseCredential } from '@dsh-cloud/platform'

type Slot = ({ credential: CredentialKey } | { config: DatabaseConfig }) & {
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

export async function mountDatabases(ctx: Context, bindings: Record<string, Slot>) {
  const databases = new Map<string, Database>()
  for (const [name, slot] of Object.entries(bindings)) {
    const { config, readonly } = 'credential' in slot ? databaseCredential(await ctx.credentials.readRecord(slot.credential)) : slot
    const { close, ...db } = await createDatabase(config, {
      readonly: readonly || slot.readonly,
      models: slot.models?.(config),
    })
    ctx.effect(() => close, `close database ${name}`)
    databases.set(name, db)
  }
  new DatabaseService(ctx, databases)
}

export default {
  inject: ['credentials'],
  apply: mountDatabases,
}
