import { credentialKey, type CredentialRecord, type GrantRecord } from '@deepseek-ai/dsh-credentials'
import type { DatabaseConfig } from '@dsh-cloud/database-client'

export const SESSION_CREDENTIAL = credentialKey('database', 'sessions')
const databaseScope = 'databases'

export function isDatabaseCredential(key: string) {
  return key === SESSION_CREDENTIAL || key.startsWith(databaseScope + '/')
}

// DSH keys allow hyphens but not underscores. Escape both to keep the mapping reversible.
export function databaseKey(slot: string) {
  return credentialKey(databaseScope, slot.replaceAll('-', '--').replaceAll('_', '-u'))
}

export function databaseSlot(key: string) {
  return key.slice(databaseScope.length + 1).replace(/--|-u/g, token => token === '--' ? '-' : '_')
}

export interface DatabaseCredential { config: DatabaseConfig; readonly: boolean }

export function databaseRecord(config: DatabaseConfig, readonly = false): GrantRecord {
  return { kind: 'grant', payload: { config, readonly } satisfies DatabaseCredential }
}

export function databaseCredential(record: CredentialRecord | undefined): DatabaseCredential {
  if (record?.kind !== 'grant') throw new Error('Missing database credential')
  const binding = record.payload as DatabaseCredential
  // Archived file bindings can still exist under the same credential key.
  if (!binding.config.url) throw new Error('Database credential requires a connection URL')
  return binding
}
