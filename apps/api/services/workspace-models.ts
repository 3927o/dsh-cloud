import type { GrantRecord } from '@deepseek-ai/dsh-credentials'
import { configureProvider, validateProvider } from '@dsh-cloud/platform/settings'
export { modelCatalog } from '@dsh-cloud/platform/settings'
import type { AgentModels, ModelSelection, ProviderUpdate } from '@dsh-cloud/contracts'
import type { EntityManager } from '@dsh-cloud/database-client'
import { agentNames, duplicate, GrantEntity, lockAgent, ProviderEntity, requireAgent, type CredentialRepository,
  type GrantRow, type PlatformDatabase } from '@dsh-cloud/platform-database'
import { DEFAULT_MODEL, defaultSelection, modelRecord, PlatformError, providerConfig, providerKey, type ProviderCredential } from '@dsh-cloud/platform'

export function listModels(credentials: CredentialRepository, agentId: string): Promise<AgentModels> {
  return credentials.db.read(async m => {
    await requireAgent(m, agentId)
    const result: AgentModels = { providers: [], defaultModel: null }
    for (const { key, value } of await credentials.list<GrantRecord>(m, agentId, 'model')) {
      if (key === DEFAULT_MODEL) result.defaultModel = defaultSelection(value)!
      else {
        const { id, name, protocol, baseURL, models, apiKey } = providerConfig(value)!
        result.providers.push({ id, name, protocol, baseURL, models, hasApiKey: !!apiKey })
      }
    }
    return result
  })
}

type Library = Pick<PlatformDatabase, 'credentials' | 'secrets'>

export function listProviders({ credentials, secrets }: Library, workspaceId: string) {
  return credentials.db.read(async m => {
    const rows = await m.getRepository(ProviderEntity).find({ where: { workspace_id: workspaceId }, order: { provider_id: 'ASC' } })
    return rows.map(row => {
      const { id, name, protocol, baseURL, models } = secrets.decrypt<ProviderCredential>(row.ciphertext)
      return { id, name, protocol, baseURL, models, hasApiKey: true }
    })
  })
}

function syncProvider(m: EntityManager, credentials: CredentialRepository, provider: ProviderCredential, grant: GrantRow) {
  const address = { owner_id: grant.agent_id, key: providerKey(provider.id), kind: 'model' } as const
  if (!grant.model_ids.length) return credentials.remove(m, address)
  const models = provider.models.filter(model => grant.model_ids.includes(model.id))
  return credentials.put(m, address, modelRecord({ ...provider, models }))
}

export function setProvider({ credentials, secrets }: Library, workspaceId: string, id: string, input?: ProviderUpdate) {
  if (input) validateProvider(input)
  return credentials.db.transaction(async m => {
    const providers = m.getRepository(ProviderEntity)
    const where = { workspace_id: workspaceId, provider_id: id }
    const row = await providers.findOne({ where, lock: { mode: 'pessimistic_write' } })
    if (!row) {
      if (!input) throw new PlatformError(404, '模型连接不存在。')
      const ciphertext = secrets.encrypt(configureProvider(id, input))
      try { await providers.insert({ ...where, ciphertext }) }
      catch (error) { duplicate(error, '连接 ID 已存在，请刷新后重试。') }
      return
    }
    const grants = await m.getRepository(GrantEntity).findBy(where)
    const available = new Set(input?.models.map(model => model.id))
    const blocked = grants.filter(g => g.model_ids.some(model => !available.has(model)))
    if (blocked.length) {
      const names = await agentNames(m, blocked.map(g => g.agent_id))
      throw new PlatformError(409, '请先取消以下 Agent 的模型授权：' + names)
    }
    if (!input) {
      await providers.delete(where)
      return
    }
    const provider = configureProvider(id, input, secrets.decrypt(row.ciphertext))
    await providers.update(where, { ciphertext: secrets.encrypt(provider) })
    for (const grant of grants) await syncProvider(m, credentials, provider, grant)
  })
}

export function setModelGrant({ credentials, secrets }: Library, agentId: string, providerId: string, modelIds: string[]) {
  return credentials.db.transaction(async m => {
    const agent = await requireAgent(m, agentId)
    const where = { workspace_id: agent.workspace_id, provider_id: providerId }
    const row = await m.getRepository(ProviderEntity).findOne({ where, lock: { mode: 'pessimistic_write' } })
    if (!row) throw new PlatformError(404, '模型连接不存在。')
    const provider = secrets.decrypt<ProviderCredential>(row.ciphertext)
    const available = new Set(provider.models.map(model => model.id))
    if (modelIds.some(id => !available.has(id))) throw new PlatformError(400, '请选择该连接中已启用的模型。')

    // Default changes acquire the same Agent lock. A grant can shrink or disappear entirely.
    await lockAgent(m, agentId)
    const grants = m.getRepository(GrantEntity)
    const grant = { ...where, agent_id: agentId, model_ids: modelIds }
    if (modelIds.length) await grants.upsert(grant, ['agent_id', 'provider_id'])
    else await grants.delete({ ...where, agent_id: agentId })
    await syncProvider(m, credentials, provider, grant)
    const selection = defaultSelection(await credentials.get(agentId, DEFAULT_MODEL, m))
    if (selection?.provider === providerId && !modelIds.includes(selection.model)) {
      await credentials.remove(m, { owner_id: agentId, key: DEFAULT_MODEL, kind: 'model' })
    }
  })
}

export function setDefaultModel(credentials: CredentialRepository, agentId: string, selection: ModelSelection | null) {
  return credentials.db.transaction(async m => {
    await lockAgent(m, agentId)
    const address = { owner_id: agentId, key: DEFAULT_MODEL, kind: 'model' } as const
    if (!selection) return credentials.remove(m, address)
    const provider = providerConfig(await credentials.get(agentId, providerKey(selection.provider), m))
    if (!provider?.models.some(model => model.id === selection.model)) throw new PlatformError(400, '请选择当前 Agent 已配置的模型。')
    await credentials.put(m, address, modelRecord(selection))
  })
}
