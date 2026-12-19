import type { Context } from '@deepseek-ai/cordis'
import { auditStartupEntries } from '@deepseek-ai/dsh-app-boot'
import { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { CredentialAccess } from '@dsh-cloud/contracts/runtime'
import { sessionModels } from '@dsh-cloud/database/session'
import { builtInDrivers } from '@dsh-cloud/database/drivers'
import { databaseCredential, databaseKey, SESSION_CREDENTIAL } from '@dsh-cloud/platform'
import DatabaseSessionPersistence from '../plugins/session-persistence-database/index.ts'
import PlatformCredentials from '../plugins/credentials.ts'
import { registerDatabaseDrivers } from '../plugins/database-drivers.ts'
import { DatabaseService, mountDatabases, preflightDatabases } from '../plugins/databases.ts'

export type HostConfig = { preflight: true } | { preflight?: false; credentials: CredentialAccess }

export async function prepareHost(ctx: Context, config: HostConfig): Promise<void> {
  // The internal persistence service and a business database named "sessions" use distinct keys.
  const host = ctx.isolate('databases')
  if (config.preflight) {
    new EmptyCredentials(ctx)
    preflightDatabases(host)
    preflightDatabases(ctx)
  } else {
    new PlatformCredentials(ctx, config.credentials)
    const drivers = await registerDatabaseDrivers(ctx, builtInDrivers)
    mountDatabases(host, drivers, async () => {
      const record = await config.credentials.readRecord(SESSION_CREDENTIAL)
      if (!record) throw new Error('请先在运行配置中配置会话库。')
      return databaseCredential(record)
    }, sessionModels)
    mountDatabases(ctx, drivers, async name => {
      const record = await config.credentials.readRecord(databaseKey(name))
      if (!record) throw new Error(`未配置业务数据库：${name}`)
      return databaseCredential(record)
    })
  }
  await host.plugin(DatabaseSessionPersistence)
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
  if (ctx.get('database' as never)) throw new Error('Profile must use ctx.databases')
}
