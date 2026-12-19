import { randomUUID } from 'node:crypto'
import { AgentEntity, AgentSessionEntity, requireAgent } from '@dsh-cloud/platform-database'
import type { DatabaseAccess } from '@dsh-cloud/database-client'

export async function createAgent(db: DatabaseAccess, workspaceId: string, name: string, description: string | null = null) {
  const agent = { id: randomUUID(), workspace_id: workspaceId, name, description, active_version_id: null, created_at: Date.now() }
  await db.transaction(m => m.getRepository(AgentEntity).insert(agent))
  return agent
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
