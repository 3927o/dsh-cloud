import type { Context } from '@deepseek-ai/cordis'
import { CredentialProvider, type CredentialRef, type CredentialKey, type CredentialRecord, type CredentialRecordEntry } from '@deepseek-ai/dsh-credentials'
import type { PlatformStore } from '@dsh-cloud/platform'

export default class PlatformCredentials extends CredentialProvider {
  private readonly store: PlatformStore
  private readonly agentId: string
  constructor(ctx: Context, config: { store: PlatformStore; agentId: string }) {
    super(ctx); this.store = config.store; this.agentId = config.agentId
  }
  async resolve(ref: CredentialRef) {
    const value = await this.store.credential(this.agentId, ref)
    return value ? { value, source: 'platform' } : undefined
  }
  async describe(ref: CredentialRef) {
    return { configured: await this.store.credentialConfigured(this.agentId, ref), writable: false }
  }
  async set(): Promise<void> { throw new Error('Credentials are managed through the admin API') }
  async unset(): Promise<void> { throw new Error('Credentials are managed through the admin API') }
  readRecord(key: CredentialKey) { return this.store.readRecord<CredentialRecord>(this.agentId, key) }
  async describeRecord(key: CredentialKey) {
    const record = (await this.listRecords()).find(row => row.key === key)
    return { configured: !!record, kind: record?.kind, writable: true }
  }
  async listRecords(): Promise<CredentialRecordEntry[]> {
    return (await this.store.records(this.agentId)).map(row => ({ key: row.key as CredentialKey, kind: row.kind as CredentialRecord['kind'] }))
  }
  async modifyRecord(key: CredentialKey, mutate: (record: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) {
    const result = await this.store.modifyRecord(this.agentId, key, mutate)
    this.notifyRecordUpdated(key)
    return result
  }
  async deleteRecord(key: CredentialKey) {
    await this.store.deleteRecord(this.agentId, key)
    this.notifyRecordUpdated(key)
  }
}
