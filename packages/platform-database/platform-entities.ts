import { EntitySchema, type EntitySchemaColumnOptions } from 'typeorm'
import { workspaceKey } from './workspace-entities.ts'

const id: EntitySchemaColumnOptions = { type: 'varchar', length: 128, primary: true }
const ref: EntitySchemaColumnOptions = { type: 'varchar', length: 128 }
const text: EntitySchemaColumnOptions = { type: 'text' }
const time: EntitySchemaColumnOptions = { type: 'bigint', transformer: { to: (v: number) => v, from: (v: string | number | null) => v === null ? null : Number(v) } }

export interface AgentRow { id: string; workspace_id: string; name: string; description: string | null; active_version_id: string | null; created_at: number }
export interface VersionRow { id: string; agent_id: string; base_version: string; artifact_path: string; summary: string | null; archive_size: number | null; archive_sha256: string | null; status: 'building' | 'ready' | 'failed'; preflight_report: string | null; created_at: number }
export interface ApiKeyRow { id: string; agent_id: string; key_hash: string; name: string | null; key_ciphertext: string | null; last_used_at: number | null; created_at: number; revoked_at: number | null }
export interface AgentSessionRow { id: string; agent_id: string; created_at: number }
export interface CredentialRow {
  owner_id: string
  key: string
  kind: 'secret' | 'database' | 'session-database' | 'model' | null
  record_kind: 'api-key' | 'grant' | null
  ciphertext: string
  updated_at: number
}

export const AgentEntity = new EntitySchema<AgentRow>({ name: 'Agent', tableName: 'agents', columns: {
  id, workspace_id: ref, name: text, description: { ...text, nullable: true }, active_version_id: { ...ref, nullable: true }, created_at: time,
}, foreignKeys: [workspaceKey], indices: [{ columns: ['workspace_id'] }] })
export const VersionEntity = new EntitySchema<VersionRow>({ name: 'AgentVersion', tableName: 'agent_versions', columns: {
  id, agent_id: ref, base_version: ref, artifact_path: text, status: { type: 'varchar', length: 16 },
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
export const CredentialEntity = new EntitySchema<CredentialRow>({ name: 'Credential', tableName: 'credentials', columns: {
  owner_id: id, key: { ...id, length: 160 }, kind: { ...ref, nullable: true },
  record_kind: { ...ref, nullable: true }, ciphertext: text, updated_at: time,
} })
export const agentEntities = [AgentEntity, VersionEntity, ApiKeyEntity, AgentSessionEntity, CredentialEntity]
