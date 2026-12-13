import { createDatabase, type DatabaseConfig } from '@dsh-cloud/database-client'
import { databaseRecord, PLATFORM_OWNER, SESSION_CREDENTIAL, type SecretBox } from '@dsh-cloud/platform'
import { platformEntities } from './entities.ts'
import { CredentialEntity } from './platform-entities.ts'
import { CredentialRepository, encryptedCredential } from './credential-repository.ts'
import { initializeSchema } from '../migrations/initial.ts'
import { migrateV2 } from '../migrations/v2.ts'
import { migrateV3 } from '../migrations/v3.ts'
import { migrateV5 } from '../migrations/v5.ts'

export async function openPlatformDatabase(config: DatabaseConfig, secrets: SecretBox) {
  const entities = platformEntities(config)
  const db = await createDatabase(config, {
    entities,
    async initialize(runner) {
      // Keep the persistent schema name when upgrading existing platform databases.
      await initializeSchema(runner, 'business', entities, { 2: migrateV2, 3: migrateV3, 5: r => migrateV5(r, secrets) })
      const session = encryptedCredential(secrets, {
        owner_id: PLATFORM_OWNER, key: SESSION_CREDENTIAL, kind: 'session-database',
      }, databaseRecord(config))
      await runner.manager.createQueryBuilder().insert().into(CredentialEntity).values(session).orIgnore().execute()
    },
  })
  return { db, credentials: new CredentialRepository(db, secrets) }
}

export * from './agent-repository.ts'
export * from './version-repository.ts'
export { CredentialRepository }
export { RunRepository, RunOwnershipLostError, toSnapshot, type TimedEvent, type RunRow } from './run-repository.ts'
export { OutboxRepository, outboxStore } from './outbox-repository.ts'
export * from './platform-entities.ts'
export { RunEntity, RunEventEntity, OutboxEntity } from './entities.ts'
