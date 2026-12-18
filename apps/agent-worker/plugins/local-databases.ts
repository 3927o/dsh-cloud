import type { Context } from '@deepseek-ai/cordis'
import { builtInDrivers } from '@dsh-cloud/database/drivers'
import { registerDatabaseDrivers } from './database-drivers.ts'
import { mountDatabases, type Bindings } from './databases.ts'

export const name = 'local-databases'

export async function apply(ctx: Context, bindings: Bindings) {
  const drivers = await registerDatabaseDrivers(ctx, builtInDrivers)
  await mountDatabases(ctx, { drivers, bindings })
}
