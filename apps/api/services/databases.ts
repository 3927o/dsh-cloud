import { lockAgent, RunRepository } from '@dsh-cloud/platform-database'
import { platformDrivers } from '@dsh-cloud/database/drivers'
import { prepareSessionDatabase } from '@dsh-cloud/database/session'
import { SchemaConflictError } from '@dsh-cloud/database/schema'
import type { DatabaseConfig, EntityManager } from '@dsh-cloud/database-client'
import { PlatformError } from '@dsh-cloud/platform'

export function validateConfig(config: DatabaseConfig) {
  const url = URL.parse(config.url)
  const protocols = config.type === 'postgres' ? ['postgres:', 'postgresql:'] : ['mysql:']
  if (!url?.hostname || !protocols.includes(url.protocol) || url.pathname.length < 2 || url.hash) {
    throw new PlatformError(400, '请检查数据库引擎、连接地址和数据库名。')
  }
}

export async function probeDatabase(config: DatabaseConfig, readonly = false) {
  validateConfig(config)
  const start = Date.now()
  try {
    const db = await platformDrivers.open(config, { readonly, probe: true })
    try { await db.query('SELECT 1') } finally { await db.close() }
    return { ok: true, latencyMs: Date.now() - start, type: config.type, readonly }
  } catch {
    return { ok: false, latencyMs: Date.now() - start, type: config.type, readonly, error: '连接失败，请检查地址、凭据和访问权限' }
  }
}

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
