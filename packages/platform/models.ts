import { createHash } from 'node:crypto'
import { credentialKey, credentialRef, type CredentialKey, type CredentialRecord, type GrantRecord } from '@deepseek-ai/dsh-credentials'
import type { ModelProvider, ModelSelection } from '@dsh-cloud/contracts'

export const PROVIDER_SCOPE = 'dsh-cloud-models'
export const DEFAULT_MODEL = credentialKey('dsh-cloud', 'default-model')
export const providerKey = (id: string) => credentialKey(PROVIDER_SCOPE, id)
export const isProviderKey = (key: string) => key.startsWith(PROVIDER_SCOPE + '/')
export type ProviderCredential = ModelProvider & { apiKey: string }
export function modelRecord(payload: ProviderCredential | ModelSelection): GrantRecord {
  return { kind: 'grant', payload }
}
export function providerConfig(record?: CredentialRecord) {
  return record?.kind === 'grant' ? record.payload as ProviderCredential : undefined
}
export function defaultSelection(record?: CredentialRecord) {
  return record?.kind === 'grant' ? record.payload as ModelSelection : undefined
}

// DSH accepts POSIX identifiers only. Pin the endpoint without putting its URL in diagnostics.
export const MODEL_REF_PREFIX = 'DSH_CLOUD_MODEL_'
export const isModelRef = (ref: string) => ref.startsWith(MODEL_REF_PREFIX)
export function modelRef({ id, baseURL }: ModelProvider) {
  const target = createHash('sha256').update(baseURL).digest('hex')
  return credentialRef(MODEL_REF_PREFIX + id.replaceAll('-', '_') + '_' + target)
}

export class ModelCredentialError extends Error {}

export async function resolveModelRef(ref: string, read: (key: CredentialKey) => Promise<CredentialRecord | undefined>) {
  const parts = /^([a-z][a-z0-9_]{0,63})_[a-f0-9]{64}$/.exec(ref.slice(MODEL_REF_PREFIX.length))
  if (!parts) throw new ModelCredentialError('无效的模型凭据引用。')
  const id = parts[1].replaceAll('_', '-')
  const provider = providerConfig(await read(providerKey(id)))
  if (!provider?.models.length || provider.id !== id || modelRef(provider) !== ref) {
    throw new ModelCredentialError('模型服务已撤销或地址已变更，请重新选择模型后重试。')
  }
  return provider.apiKey
}
