export const protocols = ['openai-completions', 'openai-responses', 'anthropic-messages'] as const
export const reasoningLevels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export const providerPattern = '^[a-z][a-z0-9\\-]{0,63}$'

export interface ModelSelection { provider: string; model: string }
export interface ModelConfig {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  input?: ('text' | 'image')[]
  reasoningEfforts?: (typeof reasoningLevels)[number][]
}

export interface ModelProvider {
  id: string
  name: string
  protocol: (typeof protocols)[number]
  baseURL: string
  models: ModelConfig[]
}
export type ProviderUpdate = Omit<ModelProvider, 'id'> & { apiKey?: string; previousBaseURL?: string }
export interface AgentModels {
  providers: (ModelProvider & { hasApiKey: boolean })[]
  defaultModel: ModelSelection | null
}
