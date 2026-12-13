import type { Context } from '@deepseek-ai/cordis'
import { auditStartupEntries } from '@deepseek-ai/dsh-app-boot'
import type { CredentialRepository } from '@dsh-cloud/database'
import type { DatabaseSlots } from '@dsh-cloud/profile-base'
import DatabaseSessionPersistence from '../plugins/session-persistence-database/index.ts'
import PlatformCredentials from '../plugins/credentials.ts'
import PlatformDatabases, { businessDatabases, sessionDatabases } from '../plugins/databases.ts'

export interface HostConfig { agentId: string; credentials: CredentialRepository; slots: DatabaseSlots; preflight?: boolean }

export async function prepareHost(ctx: Context, { credentials, agentId, slots, preflight }: HostConfig): Promise<void> {
  await ctx.plugin(PlatformCredentials, { credentials, agentId })
  // A Profile may declare its own "sessions" slot.
  const host = ctx.isolate('databases')
  await host.plugin(sessionDatabases)
  await host.plugin(DatabaseSessionPersistence)
  await ctx.plugin(businessDatabases, { slots, preflight })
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
