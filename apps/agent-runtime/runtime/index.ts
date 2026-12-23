import { resolve } from 'node:path'
import { sessionModels } from '@dsh-cloud/database/session'
import { databaseCredential, SESSION_CREDENTIAL } from '@dsh-cloud/platform'
import { RuntimeCore, type RuntimeConfig } from '@dsh-cloud/runtime'
import { mountDatabases, preflightDatabases } from '@dsh-cloud/runtime/databases'
import type { CredentialAccess } from '@dsh-cloud/contracts/runtime'
import DatabaseSessionPersistence from '../plugins/session-persistence-database/index.ts'

export type AgentRuntimeConfig = Pick<RuntimeConfig, 'profileDir' | 'onLog'>
  & ({ preflight: true } | { preflight?: false; credentials: CredentialAccess })

export class AgentRuntime extends RuntimeCore {
  constructor(config: AgentRuntimeConfig) {
    super({
      ...config,
      installAnchor: resolve(import.meta.dirname, '../package.json'),
      async mountPersistence(ctx, drivers) {
        // The internal persistence database is distinct from a business slot named "sessions".
        const host = ctx.isolate('databases')
        if (config.preflight) preflightDatabases(host)
        else mountDatabases(host, drivers!, async () => {
          const record = await config.credentials.readRecord(SESSION_CREDENTIAL)
          if (!record) throw new Error('请先在运行配置中配置会话库。')
          return databaseCredential(record)
        }, sessionModels)
        await host.plugin(DatabaseSessionPersistence)
      },
    })
  }
}
