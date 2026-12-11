import type { Context } from '@deepseek-ai/cordis'
import { mountDatabases, type DatabaseBindings } from './platform-databases.ts'

export const name = 'local-databases'
export async function apply(ctx: Context, bindings: DatabaseBindings): Promise<void> {
  await mountDatabases(ctx, bindings)
}
