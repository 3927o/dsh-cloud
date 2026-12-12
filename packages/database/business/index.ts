import type { DatabaseConfig, DatabaseModels } from '@dsh-cloud/database-client'
import { businessEntities } from './entities.ts'
import { initializeSchema } from '../migrations/initial.ts'
import { migrateV2 } from '../migrations/v2.ts'
import { migrateV3 } from '../migrations/v3.ts'
export function businessModels(config: DatabaseConfig): DatabaseModels {
  const entities = businessEntities(config)
  return { entities, initialize: runner => initializeSchema(runner, 'business', entities, [migrateV2, migrateV3]) }
}
export { RunRepository, RunOwnershipLostError, toSnapshot, type TimedEvent, type RunRow } from './run-repository.ts'
export { OutboxRepository, outboxStore } from './outbox-repository.ts'
export * from './platform-entities.ts'
export { RunEntity, RunEventEntity, OutboxEntity } from './entities.ts'
