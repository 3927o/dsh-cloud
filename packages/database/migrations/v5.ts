import type { QueryRunner } from 'typeorm'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
import { databaseKey, databaseRecord, SESSION_CREDENTIAL, type SecretBox } from '@dsh-cloud/platform'
import { encryptedCredential } from '../platform/credential-repository.ts'
import { CredentialEntity, type CredentialRow } from '../platform/platform-entities.ts'
import { schemaTable } from './initial.ts'

interface LegacyCredential {
  owner_id: string
  ref: string
  kind: CredentialRow['kind']
  ciphertext: string
  readonly: boolean
  updated_at: number
}

/** Upgrade both the separate v3 tables and the intermediate v4 credentials table. */
export async function migrateV5(runner: QueryRunner, secrets: SecretBox) {
  const tables: string[] = []
  const rows: CredentialRow[] = []
  async function read(table: string, columns: string) {
    if (!await runner.hasTable(table)) return []
    tables.push(table)
    return runner.query(`SELECT ${columns} FROM ${table}`)
  }
  function convert({ owner_id, ref, kind, ciphertext, readonly, updated_at }: LegacyCredential): CredentialRow {
    if (kind === 'secret') return { owner_id, key: ref, kind, record_kind: null, ciphertext, updated_at }
    const key = kind === 'database' ? databaseKey(ref) : SESSION_CREDENTIAL
    const config = secrets.decrypt<DatabaseConfig>(ciphertext)
    // Preserve obsolete file credentials without advertising them as usable server bindings.
    if (kind === 'database' && config.type === 'sqlite') kind = null
    return encryptedCredential(secrets, { owner_id, key, kind }, databaseRecord(config, !!readonly), updated_at)
  }

  // MySQL commits DDL immediately. A retry must also see the renamed source.
  if (await runner.hasColumn('credentials', 'ref')) await runner.renameTable('credentials', 'credentials_v4')
  for (const row of await read('credentials_v4', '*')) rows.push(convert(row))
  for (const row of await read('agent_credentials', "agent_id AS owner_id, ref, 'secret' AS kind, ciphertext, updated_at")) rows.push(convert(row))
  for (const row of await read('agent_databases', "agent_id AS owner_id, slot AS ref, 'database' AS kind, ciphertext, readonly, updated_at")) rows.push(convert(row))
  for (const row of await read('agent_credential_records', '*')) {
    rows.push({ owner_id: row.agent_id, key: row.key, kind: null, record_kind: row.kind, ciphertext: row.ciphertext, updated_at: Date.now() })
  }

  const identities = new Set(rows.map(row => JSON.stringify([row.owner_id, row.key])))
  if (identities.size !== rows.length) throw new Error('Conflicting credential keys during platform upgrade')
  await runner.createTable(schemaTable(runner, CredentialEntity), true)
  for (let i = 0; i < rows.length; i += 200) {
    await runner.manager.upsert(CredentialEntity, rows.slice(i, i + 200), ['owner_id', 'key'])
  }
  for (const table of tables) await runner.dropTable(table)
}
