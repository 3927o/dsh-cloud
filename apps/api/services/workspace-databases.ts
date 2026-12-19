import { randomUUID } from 'node:crypto'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials/types'
import type { DatabaseConfig, EntityManager } from '@dsh-cloud/database-client'
import { agentNames, BindingEntity, bindingDetails, databaseBindings, findDatabase, lockAgent, readDatabase,
  WorkspaceDatabaseEntity, type BindingRow, type CredentialRepository, type PlatformDatabase, type WorkspaceDatabase } from '@dsh-cloud/platform-database'
import { databaseCredential, databaseKey, databaseRecord, databaseSlot, PlatformError, SESSION_CREDENTIAL } from '@dsh-cloud/platform'
import { initializeSessions, lockIdleAgents, probeDatabase, requireIdle, validateConfig } from './databases.ts'

export type DatabaseInput = DatabaseConfig & { name: string; readonly?: boolean }
export interface BindingInput { databaseId: string; readonly?: boolean; poolSize?: number }

const changed = () => new PlatformError(409, '数据库或绑定已变更，请刷新后重试。')
const readOnlySession = () => new PlatformError(409, '会话库必须可写，请先解除相关会话库绑定。')
const sameTarget = (a: DatabaseConfig, b: DatabaseConfig) => a.type === b.type && a.url === b.url
const sessions = (rows: BindingRow[]) => rows.filter(b => b.key === SESSION_CREDENTIAL).map(b => b.agent_id)

function metadata(config: DatabaseConfig) {
  const url = new URL(config.url)
  return { type: config.type, target: url.host + url.pathname, poolSize: config.poolSize ?? 10 }
}

function summary({ id, name, config, readonly }: WorkspaceDatabase) {
  return { id, name, readonly, ...metadata(config) }
}

function merge(resource: WorkspaceDatabase, changes: Partial<DatabaseInput>): WorkspaceDatabase {
  const config = { type: changes.type ?? resource.config.type, url: changes.url ?? resource.config.url,
    poolSize: changes.poolSize ?? resource.config.poolSize }
  return { id: resource.id, name: changes.name?.trim() ?? resource.name, readonly: changes.readonly ?? resource.readonly, config }
}

export function listWorkspaceDatabases({ db, secrets }: PlatformDatabase, workspaceId: string) {
  return db.read(async m => {
    const rows = await m.getRepository(WorkspaceDatabaseEntity).find({ where: { workspace_id: workspaceId }, order: { name: 'ASC', id: 'ASC' } })
    return rows.map(row => summary(readDatabase(secrets, row)))
  })
}

export async function createDatabase({ db, secrets }: PlatformDatabase, workspaceId: string, input: DatabaseInput) {
  const { name, type, url, poolSize, readonly = false } = input
  const config = { type, url, poolSize }
  validateConfig(config)
  const resource = { id: randomUUID(), name: name.trim(), config, readonly }
  await db.transaction(m => m.getRepository(WorkspaceDatabaseEntity).insert({
    id: resource.id, workspace_id: workspaceId, name: resource.name, target_version: randomUUID(), ciphertext: secrets.encrypt({ config, readonly }),
  }))
  return summary(resource)
}

export async function testDatabase({ db, secrets }: PlatformDatabase, workspaceId: string, id: string, changes: Partial<DatabaseInput>) {
  const current = await db.read(m => findDatabase(m, secrets, workspaceId, id))
  const { config, readonly } = merge(current, changes)
  return probeDatabase(config, readonly)
}

function address(agentId: string, key: string) {
  return { owner_id: agentId, key, kind: key === SESSION_CREDENTIAL ? 'session-database' : 'database' } as const
}

function syncBinding(m: EntityManager, credentials: CredentialRepository, resource: WorkspaceDatabase, binding: BindingRow) {
  const config = { ...resource.config, poolSize: binding.pool_size ?? resource.config.poolSize }
  const value = databaseRecord(config, resource.readonly || binding.readonly)
  return credentials.put(m, address(binding.agent_id, binding.key), value)
}

export async function editDatabase({ db, secrets, credentials }: PlatformDatabase, workspaceId: string, id: string, changes: Partial<DatabaseInput>) {
  // External DDL stays outside the platform transaction. Re-evaluate both the target and all current users under lock.
  let prepared: DatabaseConfig | undefined
  if (changes.url !== undefined || changes.type !== undefined) {
    prepared = await db.read(async m => {
      const current = await findDatabase(m, secrets, workspaceId, id)
      const next = merge(current, changes)
      validateConfig(next.config)
      if (sameTarget(current.config, next.config)) return
      const ids = sessions(await databaseBindings(m, id))
      if (!ids.length) return
      if (next.readonly) throw readOnlySession()
      await requireIdle(m, ids)
      return next.config
    })
    if (prepared) await initializeSessions(prepared)
  }
  return db.transaction(async m => {
    const current = await findDatabase(m, secrets, workspaceId, id, true)
    const next = merge(current, changes)
    validateConfig(next.config)
    const bindings = await databaseBindings(m, id)
    const ids = sessions(bindings)
    if (ids.length && next.readonly) throw readOnlySession()
    const targetChanged = !sameTarget(current.config, next.config)
    if (ids.length && targetChanged) {
      if (!prepared || !sameTarget(prepared, next.config)) throw changed()
      await lockIdleAgents(m, ids)
    }
    const { name, config, readonly } = next
    await m.getRepository(WorkspaceDatabaseEntity).update({ id }, {
      name, ciphertext: secrets.encrypt({ config, readonly }), ...(targetChanged && { target_version: randomUUID() }),
    })
    for (const binding of bindings) await syncBinding(m, credentials, next, binding)
  })
}

export function deleteDatabase({ db, secrets }: PlatformDatabase, workspaceId: string, id: string) {
  return db.transaction(async m => {
    await findDatabase(m, secrets, workspaceId, id, true)
    const bindings = await databaseBindings(m, id)
    if (bindings.length) {
      const names = await agentNames(m, bindings.map(b => b.agent_id))
      throw new PlatformError(409, '请先解除以下 Agent 的数据库绑定：' + names)
    }
    await m.getRepository(WorkspaceDatabaseEntity).delete({ id })
  })
}

export async function bindDatabase({ db, secrets, credentials }: PlatformDatabase, workspaceId: string, agentId: string,
  usage: 'session' | { slot: string }, input?: BindingInput) {
  const key = usage === 'session' ? SESSION_CREDENTIAL : databaseKey(usage.slot)
  const where = { agent_id: agentId, key }
  let prepared: DatabaseConfig | undefined
  if (usage === 'session' && input) {
    prepared = await db.read(async m => {
      const resource = await findDatabase(m, secrets, workspaceId, input.databaseId)
      if (resource.readonly) throw new PlatformError(400, '请选择可写的会话库。')
      await requireIdle(m, [agentId])
      return resource.config
    })
    await initializeSessions(prepared)
  }

  await db.transaction(async m => {
    const bindings = m.getRepository(BindingEntity)
    const previous = await bindings.findOneBy(where)
    // Switching targets locks both resources in a stable order, before taking the Agent lock used by Run admission.
    const ids = new Set<string>()
    if (previous) ids.add(previous.database_id)
    if (input) ids.add(input.databaseId)
    const locked = new Map<string, WorkspaceDatabase>()
    for (const id of [...ids].sort()) {
      locked.set(id, await findDatabase(m, secrets, workspaceId, id, true))
    }
    const agent = await lockAgent(m, agentId)
    if (agent.workspace_id !== workspaceId) throw new PlatformError(404, '资源不存在。')
    const current = await bindings.findOneBy(where)
    if (current && !locked.has(current.database_id)) throw changed()
    if (usage === 'session') await requireIdle(m, [agentId])
    if (!input) {
      await bindings.delete(where)
      await credentials.remove(m, address(agentId, key))
      return
    }
    const target = locked.get(input.databaseId)!
    if (prepared && (target.readonly || !sameTarget(prepared, target.config))) throw changed()
    const binding = { ...where, database_id: input.databaseId, pool_size: input.poolSize ?? null, readonly: input.readonly ?? false }
    await bindings.upsert(binding, ['agent_id', 'key'])
    await syncBinding(m, credentials, target, binding)
  })
}

export function listDatabases(credentials: CredentialRepository, agentId: string) {
  return credentials.db.read(async m => {
    const details = await bindingDetails(m, agentId)
    const rows = await credentials.list<CredentialRecord>(m, agentId, 'database')
    return rows.map(({ key, value, updatedAt }) => {
      const { config, readonly } = databaseCredential(value)
      return { slot: databaseSlot(key), ...details.get(key)!, ...metadata(config), readonly, updatedAt }
    })
  })
}

export function getSessionDatabase(credentials: CredentialRepository, agentId: string) {
  return credentials.db.read(async m => {
    const record = await credentials.get<CredentialRecord>(agentId, SESSION_CREDENTIAL, m)
    if (!record) return { configured: false }
    const { name, databaseId } = (await bindingDetails(m, agentId)).get(SESSION_CREDENTIAL)!
    return { configured: true, databaseId, name, ...metadata(databaseCredential(record).config) }
  })
}
