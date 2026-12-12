import { EntitySchema, type EntitySchemaColumnOptions } from 'typeorm'

const id: EntitySchemaColumnOptions = { type: 'varchar', length: 128, primary: true }
const ref: EntitySchemaColumnOptions = { type: 'varchar', length: 128 }
const text: EntitySchemaColumnOptions = { type: 'text' }
const time: EntitySchemaColumnOptions = { type: 'bigint', transformer: { to: (v: number) => v, from: (v: string | number | null) => v === null ? null : Number(v) } }

export interface AgentRow { id: string; name: string; description: string | null; active_version_id: string | null; created_at: number }
export interface VersionRow { id: string; agent_id: string; base_version: string; artifact_path: string; summary: string | null; archive_size: number | null; archive_sha256: string | null; status: 'building' | 'ready' | 'failed'; databases: string; preflight_report: string | null; created_at: number }
export interface ApiKeyRow { id: string; agent_id: string; key_hash: string; name: string | null; key_ciphertext: string | null; last_used_at: number | null; created_at: number; revoked_at: number | null }
export interface AgentSessionRow { id: string; agent_id: string; created_at: number }
export interface CredentialRow { agent_id: string; ref: string; ciphertext: string; updated_at: number }
export interface CredentialRecordRow { agent_id: string; key: string; kind: string; ciphertext: string; revision: number }
export interface AgentDatabaseRow { agent_id: string; slot: string; ciphertext: string; readonly: boolean; updated_at: number }

export const AgentEntity = new EntitySchema<AgentRow>({ name: 'Agent', tableName: 'agents', columns: {
  id, name: text, description: { ...text, nullable: true }, active_version_id: { ...ref, nullable: true }, created_at: time,
} })
export const VersionEntity = new EntitySchema<VersionRow>({ name: 'AgentVersion', tableName: 'agent_versions', columns: {
  id, agent_id: ref, base_version: ref, artifact_path: text, status: { type: 'varchar', length: 16 }, databases: text,
  summary: { ...text, nullable: true }, archive_size: { ...time, nullable: true }, archive_sha256: { ...ref, length: 64, nullable: true },
  preflight_report: { ...text, nullable: true }, created_at: time,
}, indices: [{ columns: ['agent_id'] }] })
export const ApiKeyEntity = new EntitySchema<ApiKeyRow>({ name: 'AgentApiKey', tableName: 'agent_api_keys', columns: {
  name: { ...ref, nullable: true }, key_ciphertext: { ...text, nullable: true }, last_used_at: { ...time, nullable: true },
  id, agent_id: ref, key_hash: { ...ref, unique: true }, created_at: time, revoked_at: { ...time, nullable: true },
} })
export const AgentSessionEntity = new EntitySchema<AgentSessionRow>({ name: 'AgentSession', tableName: 'agent_sessions', columns: {
  id, agent_id: ref, created_at: time,
} })
export const CredentialEntity = new EntitySchema<CredentialRow>({ name: 'AgentCredential', tableName: 'agent_credentials', columns: {
  agent_id: id, ref: id, ciphertext: text, updated_at: time,
} })
export const CredentialRecordEntity = new EntitySchema<CredentialRecordRow>({ name: 'AgentCredentialRecord', tableName: 'agent_credential_records', columns: {
  agent_id: id, key: id, kind: ref, ciphertext: text, revision: { type: 'integer' },
} })
export const AgentDatabaseEntity = new EntitySchema<AgentDatabaseRow>({ name: 'AgentDatabase', tableName: 'agent_databases', columns: {
  agent_id: id, slot: id, ciphertext: text, readonly: { type: 'boolean', default: false }, updated_at: time,
} })
export const platformEntities = [AgentEntity, VersionEntity, ApiKeyEntity, AgentSessionEntity, CredentialEntity, CredentialRecordEntity, AgentDatabaseEntity]
