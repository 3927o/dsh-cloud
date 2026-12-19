import type { DatabaseConfig, DatabaseModels } from '@dsh-cloud/database-client'
import { platformDrivers } from '../drivers.ts'
import { sessionEntities } from './entities.ts'
import { initializeSchema } from '../schema.ts'

export function sessionModels(config: DatabaseConfig): DatabaseModels {
  return { entities: sessionEntities(config), initialize: runner => initializeSchema(runner, 'session', 1) }
}

/** Initialize the target and check the operations used by persistence without writing any rows. */
export async function prepareSessionDatabase(config: DatabaseConfig) {
  const db = await platformDrivers.open(config, { models: sessionModels(config), probe: true })
  try {
    await db.transaction(async m => {
      for (const table of m.dataSource.entityMetadatas) {
        const columns = table.columns.map(column => column.databaseName).join(', ')
        await m.query(`INSERT INTO ${table.tableName} (${columns}) SELECT ${columns} FROM ${table.tableName} WHERE 1 = 0`)
      }
      await m.query('UPDATE sessions SET lock_version = lock_version, event_count = event_count WHERE 1 = 0')
      await m.query('UPDATE session_writers SET expires_at = expires_at WHERE 1 = 0')
      await m.query('DELETE FROM session_writers WHERE 1 = 0')
    })
  } finally { await db.close() }
}

export { SessionRepository } from './session-repository.ts'
export type { SessionRow, WriterRow } from './entities.ts'
