import { randomBytes, randomUUID } from 'node:crypto'
import { IsNull } from 'typeorm'
import { ApiKeyEntity, requireAgent } from '@dsh-cloud/platform-database'
import type { DatabaseAccess } from '@dsh-cloud/database-client'
import { hashApiKey, type SecretBox } from '@dsh-cloud/platform'

export class ApiKeyService {
  private readonly db: DatabaseAccess
  readonly #secrets: SecretBox
  constructor(db: DatabaseAccess, secrets: SecretBox) { this.db = db; this.#secrets = secrets }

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
  async issue(agentId: string, name: string | null = null) {
    const key = `dsh_${randomBytes(32).toString('base64url')}`
    const id = randomUUID()
    await this.db.transaction(async m => {
      await requireAgent(m, agentId)
      await m.getRepository(ApiKeyEntity).insert({ id, agent_id: agentId, name, key_ciphertext: this.#secrets.encrypt(key),
        key_hash: hashApiKey(key), created_at: Date.now(), revoked_at: null })
    })
    return { id, key }
  }
  async list(agentId: string) {
    const rows = await this.db.read(async m => {
      await requireAgent(m, agentId)
      return m.getRepository(ApiKeyEntity).find({ where: { agent_id: agentId }, order: { created_at: 'DESC' } })
    })
    return rows.map(row => ({
      id: row.id, name: row.name, createdAt: row.created_at, lastUsedAt: row.last_used_at, revokedAt: row.revoked_at,
      key: row.key_ciphertext && row.revoked_at === null ? this.#secrets.decrypt<string>(row.key_ciphertext) : null,
    }))
  }
  async revoke(agentId: string, id: string) {
    await this.db.transaction(m => m.getRepository(ApiKeyEntity).update({ id, agent_id: agentId }, { revoked_at: Date.now(), key_ciphertext: null }))
  }
}
