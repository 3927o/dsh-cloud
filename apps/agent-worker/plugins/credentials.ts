import type { Context } from '@deepseek-ai/cordis'
import { CredentialProvider, parseCredentialKey, type CredentialRef, type CredentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { CredentialRepository } from '@dsh-cloud/database'
import { isManagedCredential, isModelRef, type resolveModelRef } from '@dsh-cloud/platform'

export default class PlatformCredentials extends CredentialProvider {
  private readonly repository: CredentialRepository
  private readonly agentId: string
  private readonly resolveModel: typeof resolveModelRef

  constructor(ctx: Context, { credentials, agentId, resolveModel }: {
    credentials: CredentialRepository; agentId: string; resolveModel: typeof resolveModelRef
  }) {
    super(ctx)
    this.repository = credentials
    this.agentId = agentId
    this.resolveModel = resolveModel
  }

  async resolve(ref: CredentialRef) {
    const value = isModelRef(ref)
      ? await this.resolveModel(ref, key => this.readRecord(key))
      : await this.repository.get(this.agentId, ref)
    return typeof value === 'string' ? { value, source: 'platform' } : undefined
  }
  async describe(ref: CredentialRef) {
    const configured = isModelRef(ref) ? !!await this.resolve(ref) : await this.repository.hasSecret(this.agentId, ref)
    return { configured, writable: false }
  }
  async set(): Promise<void> { throw new Error('Credentials are managed through the admin API') }
  async unset(): Promise<void> { throw new Error('Credentials are managed through the admin API') }

  readRecord(key: CredentialKey) {
    return this.repository.get<CredentialRecord>(this.agentId, key)
  }
  async describeRecord(key: CredentialKey) {
    const record = (await this.listRecords()).find(row => row.key === key)
    return { configured: !!record, kind: record?.kind, writable: !isManagedCredential(key) }
  }
  async listRecords() {
    const rows = await this.repository.records(this.agentId)
    return rows.map(row => ({ key: parseCredentialKey(row.key), kind: row.record_kind! }))
  }
  async modifyRecord(key: CredentialKey, mutate: (record: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) {
    if (isManagedCredential(key)) throw new Error('Credentials are managed through the admin API')
    const result = await this.repository.modifyRecord(this.agentId, key, mutate)
    this.notifyRecordUpdated(key)
    return result
  }
  async deleteRecord(key: CredentialKey) {
    if (isManagedCredential(key)) throw new Error('Credentials are managed through the admin API')
    await this.repository.deleteRecord(this.agentId, key)
    this.notifyRecordUpdated(key)
  }
}
