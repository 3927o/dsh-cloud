import type { Context } from '@deepseek-ai/cordis'
import { builtInDrivers } from '@dsh-cloud/database/drivers'
import type { DatabaseCredential } from '@dsh-cloud/platform'
import { registerDatabaseDrivers } from './database-drivers.ts'
import { mountDatabases } from './databases.ts'

export const name = 'local-databases'

export async function apply(ctx: Context, bindings: Record<string, DatabaseCredential>) {
  const drivers = await registerDatabaseDrivers(ctx, builtInDrivers)
  mountDatabases(ctx, drivers, async name => {
    if (!Object.hasOwn(bindings, name)) throw new Error(`未配置业务数据库：${name}`)
    return bindings[name]
  })
}
