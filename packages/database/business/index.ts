import type { DatabaseConfig, DatabaseModels } from '@dsh-cloud/database-client'
import { businessEntities } from './entities.ts'
import { initializeSchema } from '../migrations/initial.ts'
export function businessModels(config: DatabaseConfig): DatabaseModels {
  const entities = businessEntities(config)
  return { entities, initialize: runner => initializeSchema(runner, 'business', entities) }
}
export { RunRepository, RunOwnershipLostError, toSnapshot, type TimedEvent, type RunRow } from './run-repository.ts'
export { OutboxRepository, outboxStore } from './outbox-repository.ts'
