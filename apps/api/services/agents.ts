import { randomUUID } from 'node:crypto'
import { AgentEntity, AgentSessionEntity, insertAgent, requireAgent, type PlatformDatabase } from '@dsh-cloud/database'
import type { DatabaseAccess } from '@dsh-cloud/database-client'

export function createAgent({ config, credentials }: PlatformDatabase, name: string, description?: string) {
  return insertAgent(credentials, config, name, description)
}

export async function editAgent(db: DatabaseAccess, id: string, changes: { name?: string; description?: string | null }) {
  await db.transaction(async m => {
    await requireAgent(m, id)
    await m.getRepository(AgentEntity).update({ id }, changes)
  })
}

export async function createSession(db: DatabaseAccess, agentId: string) {
  const sessionId = randomUUID()
  await db.transaction(async m => {
    await requireAgent(m, agentId)
    await m.getRepository(AgentSessionEntity).insert({ id: sessionId, agent_id: agentId, created_at: Date.now() })
  })
  return { sessionId }
}
