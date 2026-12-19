import { isDeepStrictEqual } from 'node:util'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials/types'
import { lockAgent, requireAgent, RunRepository, type PlatformDatabase } from '@dsh-cloud/database'
import { prepareSessionDatabase } from '@dsh-cloud/database/session'
import type { DatabaseConfig, EntityManager } from '@dsh-cloud/database-client'
import { databaseCredential, databaseRecord, PlatformError, SESSION_CREDENTIAL } from '@dsh-cloud/platform'
import { probeDatabase } from './databases.ts'

// A null config selects the deployment default.
export interface SessionBinding { config: DatabaseConfig | null }

function target(config: DatabaseConfig) {
  const url = new URL(config.url)
  return url.host + url.pathname
}

function resolveConfig(platform: PlatformDatabase, { config }: SessionBinding) {
  if (config === null) return platform.config
  const url = URL.parse(config.url)
  const protocols = config.type === 'postgres' ? ['postgres:', 'postgresql:'] : ['mysql:']
  if (!url?.hostname || !protocols.includes(url.protocol) || url.pathname.length < 2 || url.hash) {
    throw new PlatformError(400, '请检查数据库引擎、连接地址和数据库名。')
  }
  return config
}

async function current(platform: PlatformDatabase, agentId: string) {
  return platform.db.read(async m => {
    await requireAgent(m, agentId)
    const rows = await platform.credentials.list<CredentialRecord>(m, agentId, 'session-database')
    const row = rows.find(r => r.key === SESSION_CREDENTIAL)
    if (!row) throw new PlatformError(404, '未找到会话库配置。')
    return { config: databaseCredential(row.value).config, updatedAt: row.updatedAt }
  })
}

export async function getSessionDatabase(platform: PlatformDatabase, agentId: string) {
  const { config, updatedAt } = await current(platform, agentId)
  return { type: config.type, target: target(config), isDefault: isDeepStrictEqual(config, platform.config),
    poolSize: config.poolSize ?? 10, updatedAt }
}

export async function testSessionDatabase(platform: PlatformDatabase, agentId: string, input: SessionBinding | null) {
  const saved = await current(platform, agentId)
  return probeDatabase(input ? resolveConfig(platform, input) : saved.config)
}

async function requireIdle(m: EntityManager, agentId: string) {
  if (await new RunRepository(m).hasActiveForAgent(agentId)) {
    throw new PlatformError(409, '该 Agent 还有排队或运行中的任务，请等任务结束后再切换。')
  }
}

export async function setSessionDatabase(platform: PlatformDatabase, agentId: string, input: SessionBinding) {
  const config = resolveConfig(platform, input)
  await platform.db.read(async m => {
    await requireAgent(m, agentId)
    await requireIdle(m, agentId)
  })
  // Do not hold the Agent lock while connecting to the target and initializing its schema.
  try {
    await prepareSessionDatabase(config)
  } catch {
    throw new PlatformError(400, '会话库初始化失败，请检查连接、表结构和建表、读写权限。原配置已保留。')
  }

  await platform.db.transaction(async m => {
    // Run submission uses the same Agent lock. Recheck after the connection attempt.
    await lockAgent(m, agentId)
    await requireIdle(m, agentId)
    await platform.credentials.put(m, { owner_id: agentId, key: SESSION_CREDENTIAL, kind: 'session-database' }, databaseRecord(config))
  })
}
