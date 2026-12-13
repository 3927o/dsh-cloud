import { Service, type Context } from '@deepseek-ai/cordis'
import { openBusinessDatabase } from '@dsh-cloud/database-client'
import { DEFAULT_SESSION_DATABASE, openSessionDatabase } from '@dsh-cloud/database/session'
import type { BusinessDatabase, DatabaseSlots } from '@dsh-cloud/profile-base'
import { businessBinding, databaseCredential, databaseKey, SESSION_CREDENTIAL, type BusinessBinding } from '@dsh-cloud/platform'

export type DatabaseBindings = Record<string, BusinessBinding>

export default class PlatformDatabases<T> extends Service {
  private readonly databases: Map<string, T>
  constructor(ctx: Context, databases: Map<string, T>) {
    super(ctx, 'databases')
    this.databases = databases
  }
  get(slot: string): T {
    const db = this.databases.get(slot)
    if (!db) throw new Error(`Database slot is not declared: ${slot}`)
    return db
  }
}

export const sessionDatabases = {
  inject: ['credentials'],
  async apply(ctx: Context) {
    const { config } = databaseCredential(await ctx.credentials.readRecord(SESSION_CREDENTIAL))
    const db = await openSessionDatabase(config)
    ctx.effect(() => () => db.close(), 'close session database')
    new PlatformDatabases(ctx, new Map([[DEFAULT_SESSION_DATABASE, { read: db.read, transaction: db.transaction }]]))
  },
}

export const businessDatabases = {
  inject: ['credentials'],
  async apply(ctx: Context, { slots, preflight }: { slots: DatabaseSlots; preflight?: boolean }) {
    if (preflight) {
      new PlatformDatabases(ctx, preflightDatabases(slots))
      return
    }
    const bindings: DatabaseBindings = {}
    for (const [slot, declaration] of Object.entries(slots)) {
      const binding = businessBinding(await ctx.credentials.readRecord(databaseKey(slot)), slot)
      bindings[slot] = { config: binding.config, readonly: binding.readonly || !!declaration.readonly }
    }
    await mountDatabases(ctx, bindings)
  },
}

export async function mountDatabases(ctx: Context, bindings: DatabaseBindings) {
  const databases = new Map<string, BusinessDatabase>()
  for (const [slot, binding] of Object.entries(bindings)) {
    const client = await openBusinessDatabase(binding.config, binding.readonly)
    ctx.effect(() => () => client.close(), `close database ${slot}`)
    databases.set(slot, { type: client.type, readonly: client.readonly, query: client.query, transaction: client.transaction })
  }
  new PlatformDatabases(ctx, databases)
}

// 上传时尚未绑定业务库。插件可以获取已声明的槽位，实际查询必须等到运行时。
function preflightDatabases(slots: DatabaseSlots) {
  const databases = new Map<string, BusinessDatabase>()
  for (const slot of Object.keys(slots)) {
    const unavailable = async () => { throw new Error(`预检期间不能访问业务数据库：${slot}`) }
    databases.set(slot, { type: 'postgres', readonly: true, query: unavailable, transaction: unavailable })
  }
  return databases
}
