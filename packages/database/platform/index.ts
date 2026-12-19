import type { DatabaseConfig, DatabaseModels } from '@dsh-cloud/database-client'
import { platformDrivers } from '../drivers.ts'
import type { SecretBox } from '@dsh-cloud/platform'
import { platformEntities } from './entities.ts'
import { CredentialRepository } from './credential-repository.ts'
import { initializeSchema } from '../migrations/initial.ts'
import { migrateV2 } from '../migrations/v2.ts'
import { migrateV3 } from '../migrations/v3.ts'
import { migrateV5 } from '../migrations/v5.ts'
import { addRunModel, migrateV7 } from '../migrations/v7.ts'
import { migrateV6 } from '../migrations/v6.ts'

export type PlatformDatabase = Awaited<ReturnType<typeof openPlatformDatabase>>

export async function openPlatformDatabase(config: DatabaseConfig, secrets: SecretBox) {
  const entities = platformEntities(config)
  const models: DatabaseModels = {
    entities,
    async initialize(runner) {
      // Keep the persistent schema name when upgrading existing platform databases.
      await initializeSchema(runner, 'business', entities, {
        // v2 reads historical runs through the current entity before later migrations run.
        2: async r => { await addRunModel(r); await migrateV2(r) },
        3: migrateV3, 5: r => migrateV5(r, secrets), 6: r => migrateV6(r, secrets, config), 7: migrateV7,
      })
    },
  }
  const db = await platformDrivers.open(config, { models })
  return { config, db, credentials: new CredentialRepository(db, secrets) }
}

export * from './agent-repository.ts'
export * from './version-repository.ts'
export { CredentialRepository, boundSlots, requireBindings } from './credential-repository.ts'
export { RunRepository, RunOwnershipLostError, toSnapshot, type TimedEvent, type RunRow } from './run-repository.ts'
export { OutboxRepository, outboxStore } from './outbox-repository.ts'
export * from './platform-entities.ts'
export { RunEntity, RunEventEntity, OutboxEntity } from './entities.ts'
