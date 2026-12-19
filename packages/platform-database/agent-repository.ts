import { In } from 'typeorm'
import type { EntityManager } from '@dsh-cloud/database-client'
import { PlatformError } from '@dsh-cloud/platform'
import { AgentEntity, AgentSessionEntity } from './platform-entities.ts'

export async function requireAgent(m: EntityManager, id: string, lock?: { mode: 'pessimistic_write' }) {
  const agent = await m.getRepository(AgentEntity).findOne({ where: { id }, lock })
  if (!agent) throw new PlatformError(404, '资源不存在。')
  return agent
}

export function lockAgent(m: EntityManager, id: string) {
  return requireAgent(m, id, { mode: 'pessimistic_write' })
}

export async function requireSession(m: EntityManager, agentId: string, id: string) {
  if (!await m.getRepository(AgentSessionEntity).existsBy({ id, agent_id: agentId })) throw new PlatformError(404, 'Session not found')
}

export async function agentNames(m: EntityManager, ids: string[]) {
  const agents = await m.getRepository(AgentEntity).find({ where: { id: In(ids) }, select: { name: true }, order: { name: 'ASC' } })
  return agents.map(a => a.name).join('、')
}
