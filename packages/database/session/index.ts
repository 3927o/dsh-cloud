import { createDatabase, type DatabaseConfig, type DatabaseModels } from '@dsh-cloud/database-client'
import { sessionEntities } from './entities.ts'
import { initializeSchema } from '../migrations/initial.ts'
export const DEFAULT_SESSION_DATABASE = 'sessions'

export function openSessionDatabase(config: DatabaseConfig) {
  return createDatabase(config, sessionModels(config))
}

export function sessionModels(config: DatabaseConfig): DatabaseModels {
  const entities = sessionEntities(config)
  return { entities, initialize: runner => initializeSchema(runner, 'session', entities) }
}
export { SessionRepository } from './session-repository.ts'
export type { SessionRow, WriterRow } from './entities.ts'
