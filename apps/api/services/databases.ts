import type { CredentialRecord } from '@deepseek-ai/dsh-credentials/types'
import { lockAgent, requireAgent, workerVersions, type CredentialRepository } from '@dsh-cloud/database'
import { platformDrivers } from '@dsh-cloud/database/drivers'
import type { DatabaseConfig, EntityManager } from '@dsh-cloud/database-client'
import { databaseCredential, databaseKey, databaseRecord, databaseSlot, PlatformError } from '@dsh-cloud/platform'
import type { DatabaseSlots } from '@dsh-cloud/profile-base'

async function binding(credentials: CredentialRepository, agentId: string, slot: string, manager?: EntityManager) {
  const record = await credentials.get<CredentialRecord>(agentId, databaseKey(slot), manager)
  if (!record) throw new PlatformError(404, 'Database slot not found')
  return databaseCredential(record)
}

export function listDatabases(credentials: CredentialRepository, agentId: string) {
  return credentials.db.read(async m => {
    const agent = await requireAgent(m, agentId)
    const versions = (await workerVersions(m, agentId)).map(v => ({ id: v.id, slots: JSON.parse(v.databases) as DatabaseSlots }))
    const active = versions.find(v => v.id === agent.active_version_id)
    const rows = await credentials.list<CredentialRecord>(m, agentId, 'database')
    return rows.map(({ key, value, updatedAt }) => {
      const slot = databaseSlot(key)
      const { config, readonly } = databaseCredential(value)
      const declaredReadonly = !!active?.slots[slot]?.readonly
      const url = new URL(config.url)
      const target = (url.username ? url.username + '@' : '') + url.host + url.pathname
      return { slot, type: config.type, target, poolSize: config.poolSize ?? 10,
        readonly, declaredReadonly, effectiveReadonly: readonly || declaredReadonly, updatedAt,
        inUseByVersionIds: versions.filter(v => Object.hasOwn(v.slots, slot)).map(v => v.id) }
    })
  })
}

export async function testDatabase(credentials: CredentialRepository, agentId: string, slot: string, input?: { config: DatabaseConfig; readonly?: boolean } | null) {
  const { config, readonly = false } = input ?? await binding(credentials, agentId, slot)
  return probeDatabase(config, readonly)
}

export async function probeDatabase(config: DatabaseConfig, readonly = false) {
  const start = Date.now()
  try {
    const db = await platformDrivers.open(config, { readonly, probe: true })
    try { await db.query('SELECT 1') } finally { await db.close() }
    return { ok: true, latencyMs: Date.now() - start, type: config.type, readonly }
  } catch {
    return { ok: false, latencyMs: Date.now() - start, type: config.type, readonly, error: '连接失败，请检查地址、凭据和访问权限' }
  }
}

export function editDatabase(credentials: CredentialRepository, agentId: string, slot: string, changes: { poolSize?: number; readonly?: boolean }) {
  return credentials.db.transaction(async m => {
    await lockAgent(m, agentId)
    const { config, readonly } = await binding(credentials, agentId, slot, m)
    if (changes.poolSize !== undefined) config.poolSize = changes.poolSize
    await credentials.put(m, { owner_id: agentId, kind: 'database', key: databaseKey(slot) }, databaseRecord(config, changes.readonly ?? readonly))
  })
}

export function setDatabase(credentials: CredentialRepository, agentId: string, slot: string, config?: DatabaseConfig, readonly = false) {
  return credentials.db.transaction(async m => {
    await lockAgent(m, agentId)
    const address = { owner_id: agentId, kind: 'database', key: databaseKey(slot) } as const
    if (config) return credentials.put(m, address, databaseRecord(config, readonly))
    const versions = await workerVersions(m, agentId)
    if (versions.some(version => Object.hasOwn(JSON.parse(version.databases), slot))) {
      throw new PlatformError(409, `Database slot is required by an active or draining version: ${slot}`)
    }
    await credentials.remove(m, address)
  })
}
