import { randomUUID } from 'node:crypto'
import type { EntityManager } from '@dsh-cloud/database-client'
import { databaseRecord, PlatformError, SESSION_CREDENTIAL } from '@dsh-cloud/platform'
import type { PlatformDatabase } from './index.ts'
import { AgentEntity, AgentSessionEntity } from './platform-entities.ts'

export async function createAgent({ db, credentials, config }: PlatformDatabase, name: string, description: string | null = null) {
  const agent = { id: randomUUID(), name, description, active_version_id: null, created_at: Date.now() }
  await db.transaction(async m => {
    await m.getRepository(AgentEntity).insert(agent)
    await credentials.put(m, { owner_id: agent.id, key: SESSION_CREDENTIAL, kind: 'session-database' }, databaseRecord(config))
  })
  return agent
}

export async function requireAgent(m: EntityManager, id: string) {
  const agent = await m.getRepository(AgentEntity).findOneBy({ id })
  if (!agent) throw new PlatformError(404, 'Agent not found')
  return agent
}

export async function lockAgent(m: EntityManager, id: string) {
  await m.getRepository(AgentEntity).update({ id }, { name: () => 'name' })
  return requireAgent(m, id)
}

export async function requireSession(m: EntityManager, agentId: string, id: string) {
  if (!await m.getRepository(AgentSessionEntity).existsBy({ id, agent_id: agentId })) throw new PlatformError(404, 'Session not found')
}
