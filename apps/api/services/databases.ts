import { lockAgent, RunRepository } from '@dsh-cloud/platform-database'
export { validateConfig, probeDatabase } from '@dsh-cloud/platform/settings'
import { prepareSessionDatabase } from '@dsh-cloud/database/session'
import { SchemaConflictError } from '@dsh-cloud/database/schema'
import type { DatabaseConfig, EntityManager } from '@dsh-cloud/database-client'
import { PlatformError } from '@dsh-cloud/platform'

export async function requireIdle(m: EntityManager, agentIds: string[]) {
  if (await new RunRepository(m).hasActiveForAgents(agentIds)) {
    throw new PlatformError(409, '关联的 Agent 还有排队或运行中的任务，请等任务结束后再切换。')
  }
}

export async function lockIdleAgents(m: EntityManager, ids: string[]) {
  for (const id of ids.sort()) await lockAgent(m, id)
  await requireIdle(m, ids)
}

export async function initializeSessions(config: DatabaseConfig) {
  // Do not hold the Agent lock while connecting to the target and initializing its schema.
  try {
    await prepareSessionDatabase(config)
  } catch (error) {
    throw new PlatformError(400, error instanceof SchemaConflictError
      ? error.message : '会话库初始化失败，请检查连接、表结构和建表、读写权限。原配置已保留。')
  }
}
