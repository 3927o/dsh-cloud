import { In } from 'typeorm'
import type { EntityManager } from '@dsh-cloud/database-client'
import { PlatformError } from '@dsh-cloud/platform'
import { AgentEntity, VersionEntity } from './platform-entities.ts'
import { RunEntity } from './entities.ts'

export async function requireVersion(m: EntityManager, agentId: string, id: string) {
  const row = await m.getRepository(VersionEntity).findOneBy({ id, agent_id: agentId })
  if (!row) throw new PlatformError(404, 'Version not found')
  return row
}

/** Old versions stay alive until all already accepted runs have drained. */
export async function workerVersions(m: EntityManager, agentId?: string) {
  const agents = await m.getRepository(AgentEntity).findBy(agentId ? { id: agentId } : {})
  const runs = await m.getRepository(RunEntity).find({ where: { ...(agentId ? { agent_id: agentId } : {}), status: In(['queued', 'running']) }, select: { agent_version_id: true } })
  const ids = [...new Set([...agents.flatMap(a => a.active_version_id ? [a.active_version_id] : []), ...runs.map(r => r.agent_version_id)])]
  return ids.length ? m.getRepository(VersionEntity).find({ where: { id: In(ids), status: 'ready' }, select: { id: true, agent_id: true, databases: true } }) : []
}
