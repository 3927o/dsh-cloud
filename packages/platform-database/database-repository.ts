import { In } from 'typeorm'
import type { EntityManager } from '@dsh-cloud/database-client'
import { PlatformError, SESSION_CREDENTIAL, type DatabaseCredential, type SecretBox } from '@dsh-cloud/platform'
import { BindingEntity, WorkspaceDatabaseEntity, type WorkspaceDatabaseRow } from './resource-entities.ts'

export interface WorkspaceDatabase extends DatabaseCredential { id: string; name: string }

export function readDatabase(secrets: SecretBox, row: WorkspaceDatabaseRow): WorkspaceDatabase {
  return { id: row.id, name: row.name, ...secrets.decrypt<DatabaseCredential>(row.ciphertext) }
}

export async function findDatabase(m: EntityManager, secrets: SecretBox, workspaceId: string, id: string, lock = false) {
  const row = await m.getRepository(WorkspaceDatabaseEntity).findOne({
    where: { id, workspace_id: workspaceId }, ...(lock && { lock: { mode: 'pessimistic_write' } }),
  })
  if (!row) throw new PlatformError(404, '数据库不存在。')
  return readDatabase(secrets, row)
}

export function databaseBindings(m: EntityManager, id: string) {
  return m.getRepository(BindingEntity).findBy({ database_id: id })
}

export async function sessionDatabaseVersions(m: EntityManager, agentIds: string[]) {
  const rows = await m.createQueryBuilder(BindingEntity, 'b')
    .innerJoin(WorkspaceDatabaseEntity.options.name, 'd', 'd.id = b.database_id')
    .select('b.agent_id', 'agentId').addSelect('d.target_version', 'version')
    .where({ agent_id: In(agentIds), key: SESSION_CREDENTIAL }).getRawMany<{ agentId: string; version: string }>()
  return new Map(rows.map(row => [row.agentId, row.version]))
}

export async function bindingDetails(m: EntityManager, agentId: string) {
  const bindings = await m.getRepository(BindingEntity).findBy({ agent_id: agentId })
  const resources = await m.getRepository(WorkspaceDatabaseEntity).find({
    where: { id: In(bindings.map(row => row.database_id)) }, select: { id: true, name: true },
  })
  const names = new Map(resources.map(row => [row.id, row.name]))
  return new Map(bindings.map(row => [row.key, {
    databaseId: row.database_id, name: names.get(row.database_id)!, readonlyOverride: row.readonly, poolSizeOverride: row.pool_size,
  }]))
}
