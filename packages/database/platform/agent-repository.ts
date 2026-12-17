import { randomUUID } from 'node:crypto'
import type { DatabaseAccess, DatabaseConfig, EntityManager } from '@dsh-cloud/database-client'
import { databaseRecord, PlatformError, SESSION_CREDENTIAL } from '@dsh-cloud/platform'
import type { CredentialRepository } from './credential-repository.ts'
import { AgentEntity, AgentSessionEntity } from './platform-entities.ts'

export async function insertAgent(credentials: CredentialRepository, sessionDatabase: DatabaseConfig, name: string, description: string | null = null) {
  const agent = { id: randomUUID(), name, description, active_version_id: null, created_at: Date.now() }
  await credentials.db.transaction(async m => {
    await m.getRepository(AgentEntity).insert(agent)
    await credentials.put(m, { owner_id: agent.id, key: SESSION_CREDENTIAL, kind: 'session-database' }, databaseRecord(sessionDatabase))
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

function ownsSession(m: EntityManager, agentId: string, id: string) {
  return m.getRepository(AgentSessionEntity).existsBy({ id, agent_id: agentId })
}

export function agentSessions(db: DatabaseAccess, agentId: string) {
  return {
    has: (id: string) => db.read(m => ownsSession(m, agentId, id)),
    ids: () => db.read(async m => {
      const rows = await m.getRepository(AgentSessionEntity).find({ where: { agent_id: agentId }, select: { id: true } })
      return rows.map(row => row.id)
    }),
  }
}

export async function requireSession(m: EntityManager, agentId: string, id: string) {
  if (!await ownsSession(m, agentId, id)) throw new PlatformError(404, 'Session not found')
}
