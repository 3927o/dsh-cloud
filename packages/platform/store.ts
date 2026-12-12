import { randomBytes, randomUUID } from 'node:crypto'
import { In, IsNull } from 'typeorm'
import type { DatabaseAccess, DatabaseConfig, EntityManager, ServerDatabaseConfig } from '@dsh-cloud/database-client'
import {
  AgentEntity, VersionEntity, ApiKeyEntity, AgentSessionEntity, CredentialEntity,
  CredentialRecordEntity, AgentDatabaseEntity, RunEntity, type VersionRow,
} from '@dsh-cloud/database'
import type { DatabaseSlots } from '@dsh-cloud/profile-base'
import { SecretBox, hashApiKey } from './crypto.ts'

export class PlatformError extends Error {
  readonly statusCode: number
  constructor(statusCode: number, message: string) { super(message); this.statusCode = statusCode }
}

export class PlatformStore {
  readonly db: DatabaseAccess
  readonly #secrets: SecretBox
  constructor(db: DatabaseAccess, secrets: SecretBox) { this.db = db; this.#secrets = secrets }

  async requireAgent(id: string, manager?: EntityManager) {
    const find = (m: EntityManager) => m.getRepository(AgentEntity).findOneBy({ id })
    const agent = await (manager ? find(manager) : this.db.read(find))
    if (!agent) throw new PlatformError(404, 'Agent not found')
    return agent
  }
  async lockAgent(id: string, manager: EntityManager) {
    await manager.getRepository(AgentEntity).update({ id }, { name: () => 'name' })
    return this.requireAgent(id, manager)
  }
  async createAgent(name: string, description: string | null = null) {
    const agent = { id: randomUUID(), name, description, active_version_id: null, created_at: Date.now() }
    await this.db.transaction(m => m.getRepository(AgentEntity).insert(agent))
    return agent
  }
  async editAgent(id: string, changes: { name?: string; description?: string | null }) {
    await this.db.transaction(async m => {
      await this.requireAgent(id, m)
      await m.getRepository(AgentEntity).update({ id }, changes)
    })
  }
  async authenticate(key: string): Promise<string | undefined> {
    const row = await this.db.read(m => m.getRepository(ApiKeyEntity).findOne({
      where: { key_hash: hashApiKey(key), revoked_at: IsNull() },
      select: { id: true, agent_id: true, last_used_at: true },
    }))
    if (!row) return
    const now = Date.now()
    if (row.last_used_at === null || now - row.last_used_at >= 60_000) {
      await this.db.transaction(m => m.getRepository(ApiKeyEntity).update({ id: row.id, last_used_at: row.last_used_at ?? IsNull() }, { last_used_at: now }))
    }
    return row.agent_id
  }
  async issueKey(agentId: string, name: string | null = null) {
    await this.requireAgent(agentId)
    const key = `dsh_${randomBytes(32).toString('base64url')}`
    const id = randomUUID()
    await this.db.transaction(m => m.getRepository(ApiKeyEntity).insert({ id, agent_id: agentId, name, key_ciphertext: this.#secrets.encrypt(key), key_hash: hashApiKey(key), created_at: Date.now(), revoked_at: null }))
    return { id, key }
  }
  async apiKeys(agentId: string) {
    await this.requireAgent(agentId)
    const rows = await this.db.read(m => m.getRepository(ApiKeyEntity).find({ where: { agent_id: agentId }, order: { created_at: 'DESC' } }))
    return rows.map(row => ({
      id: row.id, name: row.name, createdAt: row.created_at, lastUsedAt: row.last_used_at, revokedAt: row.revoked_at,
      key: row.key_ciphertext && row.revoked_at === null ? this.#secrets.decrypt<string>(row.key_ciphertext) : null,
    }))
  }
  async revokeKey(agentId: string, id: string) {
    await this.db.transaction(m => m.getRepository(ApiKeyEntity).update({ id, agent_id: agentId }, { revoked_at: Date.now(), key_ciphertext: null }))
  }
  async createSession(agentId: string) {
    await this.requireAgent(agentId)
    const sessionId = randomUUID()
    await this.db.transaction(m => m.getRepository(AgentSessionEntity).insert({ id: sessionId, agent_id: agentId, created_at: Date.now() }))
    return { sessionId }
  }
  async requireSession(agentId: string, id: string, manager?: EntityManager) {
    const find = (m: EntityManager) => m.getRepository(AgentSessionEntity).findOneBy({ id, agent_id: agentId })
    if (!await (manager ? find(manager) : this.db.read(find))) throw new PlatformError(404, 'Session not found')
  }
  async createVersion(agentId: string, artifactPath: string, baseVersion: string, archive?: { summary?: string; size: number; sha256: string }) {
    await this.requireAgent(agentId)
    const row: VersionRow = { id: randomUUID(), agent_id: agentId, artifact_path: artifactPath, base_version: baseVersion,
      summary: archive?.summary ?? null, archive_size: archive?.size ?? null, archive_sha256: archive?.sha256 ?? null,
      status: 'building', databases: '{}', preflight_report: null, created_at: Date.now() }
    await this.db.transaction(m => m.getRepository(VersionEntity).insert(row))
    return row
  }
  async version(agentId: string, id: string) {
    const row = await this.db.read(m => m.getRepository(VersionEntity).findOneBy({ id, agent_id: agentId }))
    if (!row) throw new PlatformError(404, 'Version not found')
    return row
  }
  async updateVersion(id: string, values: Partial<VersionRow>) {
    await this.db.transaction(m => m.getRepository(VersionEntity).update({ id }, values))
  }
  async activate(agentId: string, versionId: string) {
    await this.db.transaction(async m => {
      await this.lockAgent(agentId, m)
      const version = await m.getRepository(VersionEntity).findOneBy({ id: versionId, agent_id: agentId, status: 'ready' })
      if (!version) throw new PlatformError(409, 'Version is not ready')
      await this.bindings(agentId, JSON.parse(version.databases), m)
      await m.getRepository(AgentEntity).update({ id: agentId }, { active_version_id: versionId })
    })
  }
  async credentials(agentId: string) {
    await this.requireAgent(agentId)
    const rows = await this.db.read(m => m.getRepository(CredentialEntity).findBy({ agent_id: agentId }))
    return rows.map(row => {
      const value = this.#secrets.decrypt<string>(row.ciphertext)
      return { ref: row.ref, updatedAt: row.updated_at, preview: '••••' + (value.length > 8 ? value.slice(-4) : '') }
    })
  }
  async credential(agentId: string, ref: string): Promise<string | undefined> {
    const row = await this.db.read(m => m.getRepository(CredentialEntity).findOneBy({ agent_id: agentId, ref }))
    return row ? this.#secrets.decrypt<string>(row.ciphertext) : undefined
  }
  credentialConfigured(agentId: string, ref: string) {
    return this.db.read(m => m.getRepository(CredentialEntity).existsBy({ agent_id: agentId, ref }))
  }
  async setCredential(agentId: string, ref: string, value?: string) {
    await this.requireAgent(agentId)
    await this.db.transaction(async m => {
      const repo = m.getRepository(CredentialEntity)
      if (value === undefined) await repo.delete({ agent_id: agentId, ref })
      else await repo.upsert({ agent_id: agentId, ref, ciphertext: this.#secrets.encrypt(value), updated_at: Date.now() }, ['agent_id', 'ref'])
    })
  }
  async readRecord<T>(agentId: string, key: string): Promise<T | undefined> {
    const row = await this.db.read(m => m.getRepository(CredentialRecordEntity).findOneBy({ agent_id: agentId, key }))
    return row ? this.#secrets.decrypt<T>(row.ciphertext) : undefined
  }
  records(agentId: string) {
    return this.db.read(m => m.getRepository(CredentialRecordEntity).find({ where: { agent_id: agentId }, select: { key: true, kind: true } }))
  }
  modifyRecord<T extends { kind: string }>(agentId: string, key: string, mutate: (value: T | undefined) => Promise<T | undefined>): Promise<T | undefined> {
    return this.db.transaction(async m => {
      // Lock the parent too: a not-yet-existing record has no row to lock.
      await this.lockAgent(agentId, m)
      const repo = m.getRepository(CredentialRecordEntity)
      const row = await repo.findOneBy({ agent_id: agentId, key })
      const current = row ? this.#secrets.decrypt<T>(row.ciphertext) : undefined
      const next = await mutate(current)
      if (next === undefined) return current
      await repo.upsert({ agent_id: agentId, key, kind: next.kind, ciphertext: this.#secrets.encrypt(next), revision: (row?.revision ?? 0) + 1 }, ['agent_id', 'key'])
      return next
    })
  }
  async deleteRecord(agentId: string, key: string) {
    await this.db.transaction(async m => {
      await this.lockAgent(agentId, m)
      await m.getRepository(CredentialRecordEntity).delete({ agent_id: agentId, key })
    })
  }
  private async databaseBindings(m: EntityManager, filter: { agent_id?: string; slot?: string }) {
    const rows = await m.getRepository(AgentDatabaseEntity).findBy(filter)
    return rows.flatMap(({ ciphertext, ...row }) => {
      const config = this.#secrets.decrypt<DatabaseConfig>(ciphertext)
      // 旧文件绑定视为未绑定，保留原记录，允许管理员用同名槽位重新绑定。
      return config.type === 'sqlite' ? [] : [{ ...row, config }]
    })
  }
  async boundSlots(m: EntityManager, agentId?: string) {
    const bindings = await this.databaseBindings(m, agentId ? { agent_id: agentId } : {})
    return bindings.map(({ agent_id, slot }) => ({ agent_id, slot }))
  }
  async database(agentId: string, slot: string, manager?: EntityManager) {
    const read = (m: EntityManager) => this.databaseBindings(m, { agent_id: agentId, slot })
    const [row] = await (manager ? read(manager) : this.db.read(read))
    if (!row) throw new PlatformError(404, 'Database slot not found')
    return { config: row.config, readonly: row.readonly }
  }
  async databases(agentId: string) {
    return this.db.read(async m => {
      const agent = await this.requireAgent(agentId, m)
      const versions = (await this.workerVersions(agentId, m)).map(v => ({ id: v.id, slots: JSON.parse(v.databases) as DatabaseSlots }))
      const active = versions.find(v => v.id === agent.active_version_id)
      const rows = await this.databaseBindings(m, { agent_id: agentId })
      return rows.map(({ slot, config, readonly, updated_at }) => {
        const declaredReadonly = !!active?.slots[slot]?.readonly
        const url = new URL(config.url)
        const target = (url.username ? url.username + '@' : '') + url.host + url.pathname
        return { slot, type: config.type, target, poolSize: config.poolSize ?? 10,
          readonly, declaredReadonly, effectiveReadonly: readonly || declaredReadonly, updatedAt: updated_at,
          inUseByVersionIds: versions.filter(v => Object.hasOwn(v.slots, slot)).map(v => v.id) }
      })
    })
  }
  async editDatabase(agentId: string, slot: string, changes: { poolSize?: number; readonly?: boolean }) {
    await this.db.transaction(async m => {
      await this.lockAgent(agentId, m)
      const { config, readonly } = await this.database(agentId, slot, m)
      if (changes.poolSize !== undefined) config.poolSize = changes.poolSize
      await m.getRepository(AgentDatabaseEntity).update({ agent_id: agentId, slot },
        { ciphertext: this.#secrets.encrypt(config), readonly: changes.readonly ?? readonly, updated_at: Date.now() })
    })
  }
  async setDatabase(agentId: string, slot: string, config?: ServerDatabaseConfig, readonly = false) {
    await this.db.transaction(async m => {
      await this.lockAgent(agentId, m)
      const repo = m.getRepository(AgentDatabaseEntity)
      if (!config) {
        const versions = await this.workerVersions(agentId, m)
        if (versions.some(version => Object.hasOwn(JSON.parse(version.databases), slot))) {
          throw new PlatformError(409, `Database slot is required by an active or draining version: ${slot}`)
        }
        await repo.delete({ agent_id: agentId, slot })
      } else await repo.upsert({ agent_id: agentId, slot, ciphertext: this.#secrets.encrypt(config), readonly, updated_at: Date.now() }, ['agent_id', 'slot'])
    })
  }
  async bindings(agentId: string, slots: DatabaseSlots, manager?: EntityManager) {
    const read = async (m: EntityManager) => {
      const rows = await this.databaseBindings(m, { agent_id: agentId })
      return Object.fromEntries(Object.entries(slots).map(([slot, declaration]) => {
        const row = rows.find(row => row.slot === slot)
        if (!row) throw new PlatformError(409, `Database slot is not bound: ${slot}`)
        return [slot, { config: row.config, readonly: !!(declaration.readonly || row.readonly) }]
      }))
    }
    return manager ? read(manager) : this.db.read(read)
  }
  /** Old versions stay alive until all already accepted runs have drained. */
  workerVersions(agentId?: string, manager?: EntityManager) {
    const read = async (m: EntityManager) => {
      const agents = await m.getRepository(AgentEntity).findBy(agentId ? { id: agentId } : {})
      const runs = await m.getRepository(RunEntity).find({ where: { ...(agentId ? { agent_id: agentId } : {}), status: In(['queued', 'running']) }, select: { agent_version_id: true } })
      const ids = [...new Set([...agents.flatMap(a => a.active_version_id ? [a.active_version_id] : []), ...runs.map(r => r.agent_version_id)])]
      return ids.length ? m.getRepository(VersionEntity).find({ where: { id: In(ids), status: 'ready' }, select: { id: true, agent_id: true, databases: true } }) : []
    }
    return manager ? read(manager) : this.db.read(read)
  }
}
