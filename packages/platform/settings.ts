import { normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import type { ModelProvider, ProviderUpdate } from '@dsh-cloud/contracts'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
import { platformDrivers } from '@dsh-cloud/database/drivers'
import { PlatformError, type ProviderCredential } from './index.ts'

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

export function validateProvider(input: ProviderUpdate) {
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

export function configureProvider(id: string, input: ProviderUpdate, current?: ProviderCredential): ProviderCredential {
  const { name, baseURL, protocol, models, previousBaseURL } = input
  if (current && current.baseURL !== baseURL && previousBaseURL !== current.baseURL) {
    throw new PlatformError(409, '请核对原地址并确认更换。历史消息和工具结果可能发往新地址。')
  }
  const key = normalizeApiKey(input.apiKey ?? (current?.baseURL === baseURL ? current.apiKey : ''))
  if (!key.ok) throw new PlatformError(400, '请填写有效的服务密钥。新增连接或更换地址时必须填写。')
  return { id, name, baseURL, protocol, models, apiKey: key.value }
}

export function validateConfig(config: DatabaseConfig) {
  const url = URL.parse(config.url)
  const protocols = config.type === 'postgres' ? ['postgres:', 'postgresql:'] : ['mysql:']
  if (!url?.hostname || !protocols.includes(url.protocol) || url.pathname.length < 2 || url.hash) {
    throw new PlatformError(400, '请检查数据库引擎、连接地址和数据库名。')
  }
}

export async function probeDatabase(config: DatabaseConfig, readonly = false) {
  validateConfig(config)
  const start = Date.now()
  try {
    const db = await platformDrivers.open(config, { readonly, probe: true })
    try { await db.query('SELECT 1') } finally { await db.close() }
    return { ok: true, latencyMs: Date.now() - start, type: config.type, readonly }
  } catch {
    return { ok: false, latencyMs: Date.now() - start, type: config.type, readonly, error: '连接失败，请检查地址、凭据和访问权限' }
  }
}
