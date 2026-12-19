import type { FastifyInstance } from 'fastify'
import { protocols, providerPattern, reasoningLevels, type ModelSelection, type ProviderUpdate } from '@dsh-cloud/contracts'
import type { CredentialRepository } from '@dsh-cloud/platform-database'
import { listModels, modelCatalog, setDefaultModel, setProvider } from '../services/models.ts'

const provider = { type: 'string', pattern: providerPattern }
const model = { type: 'string', maxLength: 256, pattern: '^\\S+$' }
const name = { type: 'string', maxLength: 128, pattern: '\\S' }
const tokens = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
export const modelSelection = { type: 'object', additionalProperties: false, required: ['provider', 'model'], properties: { provider, model } }
const params = { type: 'object', properties: { provider } }
const body = { type: 'object', additionalProperties: false, required: ['name', 'protocol', 'baseURL', 'models'], properties: {
  name, protocol: { enum: protocols }, baseURL: { type: 'string', pattern: '^https?://' },
  previousBaseURL: { type: 'string' }, apiKey: { type: 'string', minLength: 1 },
  models: { type: 'array', items: { type: 'object', required: ['id'], additionalProperties: false, properties: {
    id: model, name, contextWindow: tokens, maxTokens: tokens,
    input: { type: 'array', uniqueItems: true, minItems: 1, items: { enum: ['text', 'image'] } },
    reasoningEfforts: { type: 'array', uniqueItems: true, items: { enum: reasoningLevels } },
  } } },
} }

type ProviderParams = { id: string; provider: string }
export function modelRoutes(server: FastifyInstance, credentials: CredentialRepository) {
  server.get('/models/catalog', async () => modelCatalog())
  server.get<{ Params: { id: string } }>('/agents/:id/models', request => listModels(credentials, request.params.id))
  server.put<{ Params: ProviderParams; Body: ProviderUpdate }>('/agents/:id/models/providers/:provider', {
    schema: { params, body },
  }, async (request, reply) => {
    await setProvider(credentials, request.params.id, request.params.provider, request.body)
    return reply.code(204).send()
  })
  server.delete<{ Params: ProviderParams }>('/agents/:id/models/providers/:provider', { schema: { params } }, async (request, reply) => {
    await setProvider(credentials, request.params.id, request.params.provider)
    return reply.code(204).send()
  })
  server.put<{ Params: { id: string }; Body: { model: ModelSelection | null } }>('/agents/:id/models/default', {
    schema: { body: { type: 'object', required: ['model'], additionalProperties: false, properties: { model: { ...modelSelection, nullable: true } } } },
  }, async (request, reply) => {
    await setDefaultModel(credentials, request.params.id, request.body.model)
    return reply.code(204).send()
  })
}
