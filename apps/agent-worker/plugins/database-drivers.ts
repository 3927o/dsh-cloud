import type { Context } from '@deepseek-ai/cordis'
import { DatabaseRegistry, type DatabaseDriver } from '@dsh-cloud/database-client'

// Keep the registry in the host closure. Profile plugins only receive their declared slots.
export async function registerDatabaseDrivers(ctx: Context, drivers: readonly DatabaseDriver[]) {
  const registry = new DatabaseRegistry()
  for (const driver of drivers) {
    await ctx.plugin({
      name: `database-driver-${driver.type}`,
      apply(scope: Context) {
        scope.effect(() => registry.register(driver), `register ${driver.type} driver`)
      },
    })
  }
  return registry
}
