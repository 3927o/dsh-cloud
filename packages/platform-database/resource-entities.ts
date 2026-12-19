import { EntitySchema, type EntitySchemaColumnOptions } from 'typeorm'
import { workspaceKey } from './workspace-entities.ts'

const ref: EntitySchemaColumnOptions = { type: 'varchar', length: 128 }
const id = { ...ref, primary: true }
const agentKey = { target: 'Agent', columnNames: ['agent_id'], referencedColumnNames: ['id'] }

export interface ProviderRow { workspace_id: string; provider_id: string; ciphertext: string }
export interface GrantRow { workspace_id: string; provider_id: string; agent_id: string; model_ids: string[] }

export const ProviderEntity = new EntitySchema<ProviderRow>({ name: 'WorkspaceModelProvider', tableName: 'workspace_model_providers',
  columns: { workspace_id: id, provider_id: id, ciphertext: { type: 'text' } }, foreignKeys: [workspaceKey],
})
export const GrantEntity = new EntitySchema<GrantRow>({ name: 'AgentModelGrant', tableName: 'agent_model_grants',
  columns: { agent_id: id, provider_id: id, workspace_id: ref, model_ids: { type: 'simple-json' } },
  foreignKeys: [agentKey, { target: 'WorkspaceModelProvider', columnNames: ['workspace_id', 'provider_id'], referencedColumnNames: ['workspace_id', 'provider_id'] }],
  indices: [{ columns: ['workspace_id', 'provider_id'] }],
})

export interface WorkspaceDatabaseRow { id: string; workspace_id: string; name: string; target_version: string; ciphertext: string }
export interface BindingRow { agent_id: string; key: string; database_id: string; readonly: boolean; pool_size: number | null }

export const WorkspaceDatabaseEntity = new EntitySchema<WorkspaceDatabaseRow>({ name: 'WorkspaceDatabase', tableName: 'workspace_databases',
  columns: { id, workspace_id: ref, name: ref, target_version: ref, ciphertext: { type: 'text' } },
  foreignKeys: [workspaceKey], indices: [{ columns: ['workspace_id'] }],
})
export const BindingEntity = new EntitySchema<BindingRow>({ name: 'AgentDatabaseBinding', tableName: 'agent_database_bindings',
  columns: { agent_id: id, key: { ...id, length: 160 }, database_id: ref, readonly: { type: 'boolean' }, pool_size: { type: 'integer', nullable: true } },
  foreignKeys: [agentKey, { target: 'WorkspaceDatabase', columnNames: ['database_id'], referencedColumnNames: ['id'] }],
  indices: [{ columns: ['database_id'] }],
})

export const resourceEntities = [ProviderEntity, GrantEntity, WorkspaceDatabaseEntity, BindingEntity]
