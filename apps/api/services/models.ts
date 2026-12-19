import { normalizeApiKey, type GrantRecord } from '@deepseek-ai/dsh-credentials'
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import type { AgentModels, ModelProvider, ModelSelection, ProviderUpdate } from '@dsh-cloud/contracts'
import { lockAgent, requireAgent, type CredentialRepository } from '@dsh-cloud/platform-database'
import { DEFAULT_MODEL, defaultSelection, modelRecord, PlatformError, providerConfig, providerKey } from '@dsh-cloud/platform'

export function modelCatalog(): ModelProvider[] {
  return (['deepseek', 'openai', 'anthropic'] as const).map(id => {
    const models = getBuiltinModels(id)
    return {
      id, name: { deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic' }[id],
      protocol: models[0]!.api as ModelProvider['protocol'], baseURL: models[0]!.baseUrl,
      models: models.map(({ id, name, contextWindow, maxTokens, input }) => ({ id, name, contextWindow, maxTokens, input })),
    }
  })
}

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

function validateProvider(input: ProviderUpdate) {
  const url = URL.parse(input.baseURL)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[?#\s]/.test(input.baseURL)) {
    throw new PlatformError(400, '请填写 HTTP(S) 服务根地址，不能包含凭据、空白、查询参数或片段。')
  }
  if (new Set(input.models.map(model => model.id)).size !== input.models.length) {
    throw new PlatformError(400, '同一连接下的模型 ID 不能重复。')
  }
  for (const { contextWindow, maxTokens } of input.models) {
    if (contextWindow && maxTokens && maxTokens > contextWindow) throw new PlatformError(400, '输出上限不能超过上下文窗口。')
  }
}

export function setProvider(credentials: CredentialRepository, agentId: string, id: string, input?: ProviderUpdate) {
  if (input) validateProvider(input)
  return credentials.db.transaction(async m => {
    await lockAgent(m, agentId)
    const address = { owner_id: agentId, key: providerKey(id), kind: 'model' } as const
    if (input) {
      const current = providerConfig(await credentials.get(agentId, address.key, m))
      const { name, baseURL, protocol, models, previousBaseURL } = input
      if (current && current.baseURL !== baseURL && previousBaseURL !== current.baseURL) {
        throw new PlatformError(409, '请核对原地址并确认更换。历史消息和工具结果可能发往新地址。')
      }
      const key = normalizeApiKey(input.apiKey ?? (current?.baseURL === baseURL ? current.apiKey : ''))
      if (!key.ok) throw new PlatformError(400, '请填写有效的服务密钥。新增连接或更换地址时必须填写。')
      await credentials.put(m, address, modelRecord({ id, name, baseURL, protocol, models, apiKey: key.value }))
    } else await credentials.remove(m, address)

    const selection = defaultSelection(await credentials.get(agentId, DEFAULT_MODEL, m))
    if (selection?.provider === id && !input?.models.some(model => model.id === selection.model)) {
      await credentials.remove(m, { ...address, key: DEFAULT_MODEL })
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
