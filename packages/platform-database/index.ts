import type { DatabaseConfig, DatabaseModels } from '@dsh-cloud/database-client'
import { platformDrivers } from '@dsh-cloud/database/drivers'
import { initializeSchema } from '@dsh-cloud/database/schema'
import type { SecretBox } from '@dsh-cloud/platform'
import { platformEntities } from './entities.ts'
import { CredentialRepository } from './credential-repository.ts'

export type PlatformDatabase = Awaited<ReturnType<typeof openPlatformDatabase>>

export async function openPlatformDatabase(config: DatabaseConfig, secrets: SecretBox) {
  const models: DatabaseModels = { entities: platformEntities(config), initialize: runner => initializeSchema(runner, 'business', 13) }
  const db = await platformDrivers.open(config, { models })
  return { config, db, secrets, credentials: new CredentialRepository(db, secrets) }
}

export * from './agent-repository.ts'
export * from './version-repository.ts'
export { CredentialRepository, sessionDatabaseOwners, requireSessionDatabase, missingSessionDatabase } from './credential-repository.ts'
export { RunRepository, RunOwnershipLostError, toSnapshot, type TimedEvent, type RunRow, type SessionBatch } from './run-repository.ts'
export { OutboxRepository, outboxStore } from './outbox-repository.ts'
export * from './platform-entities.ts'
export { RunEntity, RunEventEntity, OutboxEntity } from './entities.ts'
export * from './workspace-entities.ts'
export { duplicate } from './errors.ts'
export * from './resource-entities.ts'
export * from './database-repository.ts'
export { sessionSummaries } from './trace-repository.ts'
