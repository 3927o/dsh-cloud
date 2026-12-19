import type { Context } from '@deepseek-ai/cordis'
import { auditStartupEntries } from '@deepseek-ai/dsh-app-boot'
import { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { agentSessions, requireBindings, type CredentialRepository } from '@dsh-cloud/database'
import { sessionModels } from '@dsh-cloud/database/session'
import { builtInDrivers } from '@dsh-cloud/database/drivers'
import { databaseKey, resolveModelRef, SESSION_CREDENTIAL } from '@dsh-cloud/platform'
import type { Database, DatabaseSlots } from '@dsh-cloud/profile-base'
import DatabaseSessionPersistence from '../plugins/session-persistence-database/index.ts'
import PlatformCredentials from '../plugins/credentials.ts'
import { registerDatabaseDrivers } from '../plugins/database-drivers.ts'
import { createDatabasesPlugin, DatabaseService } from '../plugins/databases.ts'

export type HostConfig = { slots: DatabaseSlots } & (
  | { preflight: true }
  | { preflight?: false; agentId: string; credentials: CredentialRepository }
)

export async function prepareHost(ctx: Context, config: HostConfig): Promise<void> {
  // A Profile may declare its own "sessions" slot.
  const host = ctx.isolate('databases')
  if (config.preflight) {
    new EmptyCredentials(ctx)
    preparePreflightDatabases(host, { sessions: {} })
    await host.plugin(DatabaseSessionPersistence, { has: async () => false, ids: async () => [] })
    return preparePreflightDatabases(ctx, config.slots)
  }
  const { credentials, agentId, slots } = config
  const names = Object.keys(slots)
  if (names.length) await credentials.db.read(m => requireBindings(m, agentId, names))
  await ctx.plugin(PlatformCredentials, { credentials, agentId, resolveModel: resolveModelRef })
  const drivers = await registerDatabaseDrivers(ctx, builtInDrivers)
  await host.plugin(createDatabasesPlugin(drivers, {
    sessions: { credential: SESSION_CREDENTIAL, refresh: true, models: sessionModels },
  }))
  await host.plugin(DatabaseSessionPersistence, agentSessions(credentials.db, agentId))
  const bindings = Object.fromEntries(Object.entries(slots).map(([name, { readonly }]) =>
    [name, { credential: databaseKey(name), readonly }]))
  await ctx.plugin(createDatabasesPlugin(drivers, bindings))
}

class EmptyCredentials extends CredentialProvider {
  async resolve() { return undefined }
  async describe() { return { configured: false, writable: false } }
  async listRecords() { return [] }
  readRecord = this.resolve
  describeRecord = this.describe
  async set(): Promise<never> { throw new Error('预检期间不能写入凭据') }
  unset = this.set
  modifyRecord = this.set
  deleteRecord = this.set
}

// During upload the Profile may resolve its slots, but cannot query live data.
function preparePreflightDatabases(ctx: Context, slots: DatabaseSlots) {
  const databases = new Map<string, Database>()
  for (const name of Object.keys(slots)) {
    const unavailable = async () => { throw new Error(`预检期间不能访问业务数据库：${name}`) }
    databases.set(name, { type: 'postgres', readonly: true, acquire: unavailable, query: unavailable, read: unavailable, transaction: unavailable })
  }
  new DatabaseService(ctx, databases)
}

export async function auditHost(ctx: Context, { preflight }: HostConfig): Promise<void> {
  const Credentials = preflight ? EmptyCredentials : PlatformCredentials
  await auditStartupEntries(ctx, 'dsh-cloud', warning => { throw new Error(warning) })
  const routes = ctx.llm.listProviders()
  if (routes.length || ctx.get('agentDefaultModel') || ctx.get('piAiProviders')) {
    throw new Error('请移除 Profile 自带的模型适配器、鉴权或默认模型，在运行配置中设置模型。重复连接 ' + routes.map(r => r.id).join(', '))
  }
  for (const entry of ctx.loader.entries()) {
    if (entry.disabled) continue
    if (entry.fiber?.state !== 2) throw new Error(`Inactive plugin: ${entry.options.id} (${entry.options.name})`)
    const scope = entry.fiber.ctx
    if (!(scope.get('sessionPersistence') instanceof DatabaseSessionPersistence)
      || !(scope.get('credentials') instanceof Credentials)
      || !(scope.get('databases') instanceof DatabaseService)) throw new Error(`Profile overrides a host service: ${entry.options.id}`)
  }
  if (!(ctx.sessionPersistence instanceof DatabaseSessionPersistence) || !(ctx.credentials instanceof Credentials)
    || !(ctx.databases instanceof DatabaseService)) throw new Error('Profile replaced a host service')
  if (ctx.get('database' as never)) throw new Error('Profile must use declared database slots')
}
