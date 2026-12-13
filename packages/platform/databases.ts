import { credentialKey, type CredentialRecord, type GrantRecord } from '@deepseek-ai/dsh-credentials'
import type { DatabaseConfig, ServerDatabaseConfig } from '@dsh-cloud/database-client'

export const PLATFORM_OWNER = 'platform'
export const SESSION_CREDENTIAL = credentialKey(PLATFORM_OWNER, 'sessions')
const databaseScope = 'databases'

export function isManagedCredential(key: string) {
  return key.startsWith(PLATFORM_OWNER + '/') || key.startsWith(databaseScope + '/')
}

// DSH keys allow hyphens but not underscores. Escape both to keep the mapping reversible.
export function databaseKey(slot: string) {
  return credentialKey(databaseScope, slot.replaceAll('-', '--').replaceAll('_', '-u'))
}

export function databaseSlot(key: string) {
  return key.slice(databaseScope.length + 1).replace(/--|-u/g, token => token === '--' ? '-' : '_')
}

export interface DatabaseCredential { config: DatabaseConfig; readonly: boolean }
export interface BusinessBinding extends DatabaseCredential { config: ServerDatabaseConfig }

export function databaseRecord(config: DatabaseConfig, readonly = false): GrantRecord {
  return { kind: 'grant', payload: { config, readonly } satisfies DatabaseCredential }
}

export function databaseCredential(record: CredentialRecord | undefined): DatabaseCredential {
  if (record?.kind !== 'grant') throw new Error('Missing database credential')
  return record.payload as DatabaseCredential
}

export function businessBinding(record: CredentialRecord | undefined, slot: string): BusinessBinding {
  if (!record) throw new Error(`Database slot is not bound: ${slot}`)
  const { config, readonly } = databaseCredential(record)
  if (config.type === 'sqlite') throw new Error(`Expected a server database for slot: ${slot}`)
  return { config, readonly }
}
