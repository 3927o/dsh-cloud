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
  // MySQL may have already committed earlier batches. Leave unrelated keys to fail on insert.
  const agents = await runner.manager.createQueryBuilder(AgentEntity, 'a')
    .leftJoin('credentials', 'c', 'c.owner_id = a.id AND c.key = :key AND c.kind = :kind AND c.record_kind = :record',
      { key: SESSION_CREDENTIAL, kind: 'session-database', record: 'grant' })
    .where('c.owner_id IS NULL').select('a.id').getMany()
  for (let i = 0; i < agents.length; i += 200) {
    await credentials.insert(agents.slice(i, i + 200).map(({ id }) => encryptedCredential(secrets,
      { owner_id: id, key: SESSION_CREDENTIAL, kind: 'session-database' }, record)))
  }
  if (legacy) await credentials.delete({ owner_id: legacy.owner_id, key: legacy.key })
}
