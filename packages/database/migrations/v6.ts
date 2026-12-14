import type { QueryRunner } from 'typeorm'
import type { GrantRecord } from '@deepseek-ai/dsh-credentials/types'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
import { databaseRecord, SESSION_CREDENTIAL, type SecretBox } from '@dsh-cloud/platform'
import { AgentEntity, CredentialEntity } from '../platform/platform-entities.ts'
import { encryptedCredential } from '../platform/credential-repository.ts'

export async function migrateV6(runner: QueryRunner, secrets: SecretBox, config: DatabaseConfig) {
  const credentials = runner.manager.getRepository(CredentialEntity)
  const legacy = await credentials.findOneBy({ owner_id: 'platform', key: 'platform/sessions' })
  const record = legacy ? secrets.decrypt<GrantRecord>(legacy.ciphertext) : databaseRecord(config)
  const agents = await runner.manager.getRepository(AgentEntity).find({ select: { id: true } })
  // Insert only. A pre-existing plugin record with the same key must not be overwritten.
  for (let i = 0; i < agents.length; i += 200) {
    await credentials.insert(agents.slice(i, i + 200).map(({ id }) => encryptedCredential(secrets,
      { owner_id: id, key: SESSION_CREDENTIAL, kind: 'session-database' }, record)))
  }
  if (legacy) await credentials.delete({ owner_id: legacy.owner_id, key: legacy.key })
}
