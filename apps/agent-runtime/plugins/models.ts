import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { credentialKeyId } from '@deepseek-ai/dsh-credentials'
import * as piAi from '@deepseek-ai/dsh-llm-pi-ai'
import { DEFAULT_MODEL, defaultSelection, isProviderKey, modelRef, providerConfig, providerKey, type ProviderCredential } from '@dsh-cloud/platform'

function profile(provider: ProviderCredential): piAi.PiAiProviderProfile {
  return {
    displayName: provider.name, api: provider.protocol, baseURL: provider.baseURL, apiKeyEnv: modelRef(provider),
    models: provider.models.map(({ reasoningEfforts, ...model }) => ({
      ...model,
      reasoningEfforts: reasoningEfforts === undefined ? undefined : reasoningEfforts.length
        ? Object.fromEntries(reasoningEfforts.map(level => [level, level])) : false,
    })),
  }
}

export async function mountModels(ctx: Context) {
  await ctx.plugin(piAi)
  const active = new Map<string, { config: piAi.PiAiProviderProfile; registration: piAi.PiAiProviderRegistration }>()
  const pending = new Map<string, Promise<void>>()

  // Serialize the read and the registration together. No network stream holds this queue.
  async function refresh(id: string) {
    const previous = pending.get(id) ?? Promise.resolve()
    const update = () => updateProvider(id)
    const current = previous.then(update, update)
    pending.set(id, current)
    try { await current } finally { if (pending.get(id) === current) pending.delete(id) }
  }

  async function updateProvider(id: string) {
    const provider = providerConfig(await ctx.credentials.readRecord(providerKey(id)))
    const previous = active.get(id)
    // An empty pi-ai list can inherit a built-in catalog. Only explicit choices may be served.
    if (!provider?.models.length) {
      previous?.registration()
      active.delete(id)
      return
    }
    const config = profile(provider)
    if (!previous) active.set(id, { config, registration: ctx.piAiProviders.register(id, config) })
    else if (!isDeepStrictEqual(previous.config, config)) {
      previous.registration.replace(config)
      previous.config = config
    }
  }

  async function sync() {
    const records = await ctx.credentials.listRecords()
    const ids = new Set(active.keys())
    for (const { key } of records) if (isProviderKey(key)) ids.add(credentialKeyId(key))
    await Promise.all([...ids].map(refresh))
    return defaultSelection(await ctx.credentials.readRecord(DEFAULT_MODEL))
  }

  function requireModel({ provider, model }: ModelSelection) {
    const entry = active.get(provider)?.config.models?.find(m => m.id === model)
    if (!entry) throw new Error(`模型 ${provider} / ${model} 不可用，请重新选择模型。`)
    if (entry.input && !entry.input.includes('text')) throw new Error(`模型 ${provider} / ${model} 不支持文本输入，请重新选择模型。`)
  }

  async function validate(target: ModelSelection, signal: AbortSignal) {
    const { provider, model } = target
    requireModel(target)
    if (!await ctx.llm.isModelInCatalog(provider, model)) {
      throw new Error(`模型 ${provider} / ${model} 不可用，请重新选择模型。`)
    }
    try { await ctx.llm.resolveCallConfig(target, signal) }
    catch (error) {
      signal.throwIfAborted()
      throw new Error(`模型 ${provider} / ${model} 能力不匹配，请重新选择模型。`, { cause: error })
    }
  }

  await sync()
  ctx.on('agent/request', async ({ signal }, next) => {
    const request = await next()
    signal.throwIfAborted()
    await refresh(request.provider)
    requireModel(request)
    // DSH prepares the exact model and freezes the adapter snapshot immediately after this hook.
    return request
  })
  // Gateways can echo the Authorization header in an error body. Keep DSH's retry facts
  // but never pass that body to assistant frames, the session log, or Run diagnostics.
  ctx.on('llm/stream', async function* ({ provider, model }, next) {
    for await (const chunk of next()) {
      if (chunk.type !== 'finish' || !('failure' in chunk.reason)) {
        yield chunk
        continue
      }
      const { kind, failure } = chunk.reason
      const status = failure.status ?? failure.message.match(/^[45]\d\d\b/)?.[0]
      const message = `模型 ${provider} / ${model} 调用失败（${failure.code}${status ? ' · HTTP ' + status : ''}）`
      yield { type: 'finish', reason: { kind, failure: { ...failure, message } } }
    }
  })
  return { sync, validate }
}
