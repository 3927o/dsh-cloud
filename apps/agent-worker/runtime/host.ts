import type { Context } from '@deepseek-ai/cordis'
import { auditStartupEntries } from '@deepseek-ai/dsh-app-boot'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
import type { PlatformStore } from '@dsh-cloud/platform'
import type { BusinessDatabase, DatabaseSlots } from '@dsh-cloud/profile-base'
import DatabaseSessionPersistence from '../plugins/session-persistence-database/index.ts'
import PlatformCredentials from '../plugins/platform-credentials.ts'
import PlatformDatabases, { mountDatabases } from '../plugins/platform-databases.ts'

export interface HostConfig { agentId: string; store: PlatformStore; sessionDatabase: DatabaseConfig; slots: DatabaseSlots; preflight?: boolean }

// 上传时尚未绑定业务库。插件可以获取已声明的槽位，实际查询必须等到运行时。
function preflightDatabases(slots: DatabaseSlots) {
  const databases = new Map<string, BusinessDatabase>()
  for (const slot of Object.keys(slots)) {
    const unavailable = async () => { throw new Error(`预检期间不能访问业务数据库：${slot}`) }
    databases.set(slot, { type: 'postgres', readonly: true, query: unavailable, transaction: unavailable })
  }
  return databases
}

export async function prepareHost(ctx: Context, config: HostConfig): Promise<void> {
  await ctx.plugin(DatabaseSessionPersistence, { database: config.sessionDatabase })
  await ctx.plugin(PlatformCredentials, { store: config.store, agentId: config.agentId })
  if (config.preflight) await ctx.plugin(PlatformDatabases, preflightDatabases(config.slots))
  else await mountDatabases(ctx, await config.store.bindings(config.agentId, config.slots))
}
export async function auditHost(ctx: Context): Promise<void> {
  await auditStartupEntries(ctx, 'dsh-cloud', warning => { throw new Error(warning) })
  for (const entry of ctx.loader.entries()) {
    if (entry.disabled) continue
    if (entry.fiber?.state !== 2) throw new Error(`Inactive plugin: ${entry.options.id} (${entry.options.name})`)
    const scope = entry.fiber.ctx
    if (!(scope.get('sessionPersistence') instanceof DatabaseSessionPersistence)
      || !(scope.get('credentials') instanceof PlatformCredentials)
      || !(scope.get('databases') instanceof PlatformDatabases)) throw new Error(`Profile overrides a host service: ${entry.options.id}`)
  }
  if (!(ctx.sessionPersistence instanceof DatabaseSessionPersistence) || !(ctx.credentials instanceof PlatformCredentials)
    || !(ctx.databases instanceof PlatformDatabases)) throw new Error('Profile replaced a host service')
  if (ctx.get('database' as never)) throw new Error('Profile must use declared database slots')
}
