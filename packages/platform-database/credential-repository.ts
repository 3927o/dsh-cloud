import { In, IsNull, Not } from 'typeorm'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials/types'
import type { DatabaseAccess, EntityManager } from '@dsh-cloud/database-client'
import { PlatformError, SESSION_CREDENTIAL, type SecretBox } from '@dsh-cloud/platform'
import { CredentialEntity, type CredentialRow } from './platform-entities.ts'

type Address = Pick<CredentialRow, 'owner_id' | 'key' | 'kind'>
type Value = string | CredentialRecord

export async function sessionDatabaseOwners(m: EntityManager, agentId?: string | string[]) {
  const rows = await m.getRepository(CredentialEntity).find({
    where: { kind: 'session-database', key: SESSION_CREDENTIAL, ...(agentId ? { owner_id: Array.isArray(agentId) ? In(agentId) : agentId } : {}) },
    select: { owner_id: true },
  })
  return new Set(rows.map(row => row.owner_id))
}

export const missingSessionDatabase = () => new PlatformError(409, '请先在运行配置中配置会话库。')

export async function requireSessionDatabase(m: EntityManager, agentId: string) {
  if (!(await sessionDatabaseOwners(m, agentId)).has(agentId)) throw missingSessionDatabase()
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

  records(agentId: string) {
    return this.db.read(m => m.getRepository(CredentialEntity).find({
      where: { owner_id: agentId, record_kind: Not(IsNull()) },
      select: { key: true, record_kind: true },
    }))
  }

  async put(m: EntityManager, address: Address, value: Value) {
    const row = { ...address, record_kind: typeof value === 'string' ? null : value.kind,
      ciphertext: this.#secrets.encrypt(value), updated_at: Date.now() }
    await m.getRepository(CredentialEntity).upsert(row, ['owner_id', 'key'])
  }

  async remove(m: EntityManager, address: Address) {
    await m.getRepository(CredentialEntity).delete({ ...address, kind: address.kind ?? IsNull() })
  }
}
