import type { FastifyInstance } from 'fastify'
import { protocols, reasoningLevels, type ModelSelection, type ProviderUpdate } from '@dsh-cloud/contracts'
import type { PlatformDatabase } from '@dsh-cloud/platform-database'
import { listModels, listProviders, modelCatalog, setDefaultModel, setModelGrant, setProvider } from '../services/workspace-models.ts'
import { model, modelSelection, provider } from '../schemas.ts'

const name = { type: 'string', maxLength: 128, pattern: '\\S' }
const tokens = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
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

type ProviderParams = { provider: string }
export function modelRoutes(server: FastifyInstance, services: PlatformDatabase) {
  const { credentials } = services
  server.get('/models/catalog', async () => modelCatalog())
  server.get('/workspaces/:wid/models/providers', request => listProviders(services, request.workspaceId))
  server.get<{ Params: { agentId: string } }>('/agents/:agentId/models', request => listModels(credentials, request.params.agentId))
  server.put<{ Params: ProviderParams; Body: ProviderUpdate }>('/workspaces/:wid/models/providers/:provider', {
    schema: { params, body },
  }, async (request, reply) => {
    await setProvider(services, request.workspaceId, request.params.provider, request.body)
    return reply.code(204).send()
  })
  server.delete<{ Params: ProviderParams }>('/workspaces/:wid/models/providers/:provider', { schema: { params } }, async (request, reply) => {
    await setProvider(services, request.workspaceId, request.params.provider)
    return reply.code(204).send()
  })
  server.put<{ Params: ProviderParams & { agentId: string }; Body: { modelIds: string[] } }>('/agents/:agentId/models/grants/:provider', {
    schema: { params, body: { type: 'object', required: ['modelIds'], additionalProperties: false,
      properties: { modelIds: { type: 'array', uniqueItems: true, items: model } } } },
  }, async (request, reply) => {
    await setModelGrant(services, request.params.agentId, request.params.provider, request.body.modelIds)
    return reply.code(204).send()
  })
  server.put<{ Params: { agentId: string }; Body: { model: ModelSelection | null } }>('/agents/:agentId/models/default', {
    schema: { body: { type: 'object', required: ['model'], additionalProperties: false, properties: { model: { ...modelSelection, nullable: true } } } },
  }, async (request, reply) => {
    await setDefaultModel(credentials, request.params.agentId, request.body.model)
    return reply.code(204).send()
  })
}
