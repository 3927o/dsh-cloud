import type { Context } from '@deepseek-ai/cordis'
import { CredentialProvider, type CredentialRef, type CredentialKey } from '@deepseek-ai/dsh-credentials'
import type { CredentialAccess, MutateRecord } from '@dsh-cloud/contracts/runtime'
import { isManagedCredential } from '@dsh-cloud/platform'

export default class PlatformCredentials extends CredentialProvider {
  private readonly access: CredentialAccess
  constructor(ctx: Context, access: CredentialAccess) {
    super(ctx)
    this.access = access
  }

  resolve(ref: CredentialRef) { return this.access.resolve(ref) }
  async describe(ref: CredentialRef) { return { configured: !!await this.resolve(ref), writable: false } }
  async set(): Promise<void> { throw new Error('Credentials are managed through the admin API') }
  unset = this.set

  readRecord(key: CredentialKey) { return this.access.readRecord(key) }
  async describeRecord(key: CredentialKey) {
    const record = (await this.listRecords()).find(row => row.key === key)
    return { configured: !!record, kind: record?.kind, writable: !isManagedCredential(key) }
  }
  listRecords() { return this.access.listRecords() }
  async modifyRecord(key: CredentialKey, mutate: MutateRecord) {
    const result = await this.access.modifyRecord(key, mutate)
    this.notifyRecordUpdated(key)
    return result
  }
  async deleteRecord(key: CredentialKey) {
    await this.access.deleteRecord(key)
    this.notifyRecordUpdated(key)
  }
}
