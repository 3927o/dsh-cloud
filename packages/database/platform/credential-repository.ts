import { IsNull, Not } from 'typeorm'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials/types'
import type { DatabaseAccess, EntityManager } from '@dsh-cloud/database-client'
import { databaseSlot, PlatformError, type SecretBox } from '@dsh-cloud/platform'
import { lockAgent } from './agent-repository.ts'
import { CredentialEntity, type CredentialRow } from './platform-entities.ts'

type Address = Pick<CredentialRow, 'owner_id' | 'key' | 'kind'>
type Value = string | CredentialRecord

export function encryptedCredential(secrets: SecretBox, address: Address, value: Value, updated_at = Date.now()): CredentialRow {
  return { ...address, record_kind: typeof value === 'string' ? null : value.kind, ciphertext: secrets.encrypt(value), updated_at }
}

export async function boundSlots(m: EntityManager, agentId?: string) {
  const rows = await m.getRepository(CredentialEntity).find({
    where: { kind: 'database', record_kind: 'grant', ...(agentId ? { owner_id: agentId } : {}) },
    select: { owner_id: true, key: true },
  })
  return rows.map(row => ({ agent_id: row.owner_id, slot: databaseSlot(row.key) }))
}

export async function requireBindings(m: EntityManager, agentId: string, slots: string[]) {
  if (!slots.length) return
  const bound = new Set((await boundSlots(m, agentId)).map(row => row.slot))
  const missing = slots.find(slot => !bound.has(slot))
  if (missing) throw new PlatformError(409, `Database slot is not bound: ${missing}`)
}

export class CredentialRepository {
  readonly db: DatabaseAccess
  readonly #secrets: SecretBox
  constructor(db: DatabaseAccess, secrets: SecretBox) { this.db = db; this.#secrets = secrets }

  async get<T extends Value>(owner_id: string, key: string, manager?: EntityManager): Promise<T | undefined> {
    const read = (m: EntityManager) => m.getRepository(CredentialEntity).findOneBy({ owner_id, key })
    const row = await (manager ? read(manager) : this.db.read(read))
    return row ? this.#secrets.decrypt<T>(row.ciphertext) : undefined
  }

  async list<T extends Value>(m: EntityManager, owner_id: string, kind: NonNullable<CredentialRow['kind']>) {
    const rows = await m.getRepository(CredentialEntity).findBy({ owner_id, kind })
    return rows.map(({ key, ciphertext, updated_at }) => ({ key, value: this.#secrets.decrypt<T>(ciphertext), updatedAt: updated_at }))
  }

  hasSecret(owner_id: string, key: string) {
    return this.db.read(m => m.getRepository(CredentialEntity).existsBy({ owner_id, key, kind: 'secret' }))
  }

  records(agentId: string) {
    return this.db.read(m => m.getRepository(CredentialEntity).find({
      where: { owner_id: agentId, record_kind: Not(IsNull()) },
      select: { key: true, record_kind: true },
    }))
  }

  async put(m: EntityManager, address: Address, value: Value) {
    const row = encryptedCredential(this.#secrets, address, value)
    await m.getRepository(CredentialEntity).upsert(row, ['owner_id', 'key'])
  }

  async remove(m: EntityManager, address: Address) {
    await m.getRepository(CredentialEntity).delete({ ...address, kind: address.kind ?? IsNull() })
  }

  modifyRecord(owner_id: string, key: string, mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) {
    return this.db.transaction(async m => {
      // A not-yet-existing record has no row to lock.
      await lockAgent(m, owner_id)
      const row = await m.getRepository(CredentialEntity).findOneBy({ owner_id, key })
      const current = row ? this.#secrets.decrypt<CredentialRecord>(row.ciphertext) : undefined
      const next = await mutate(current)
      if (next === undefined) return current
      await this.put(m, { owner_id, key, kind: row?.kind ?? null }, next)
      return next
    })
  }

  deleteRecord(owner_id: string, key: string) {
    return this.db.transaction(async m => {
      await lockAgent(m, owner_id)
      await this.remove(m, { owner_id, key, kind: null })
    })
  }
}
