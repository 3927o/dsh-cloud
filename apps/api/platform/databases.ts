import type { FastifyInstance } from 'fastify'
import type { PlatformDatabase } from '@dsh-cloud/platform-database'
import { probeDatabase } from '../services/databases.ts'
import { bindDatabase, createDatabase, deleteDatabase, editDatabase, getSessionDatabase, listDatabases,
  listWorkspaceDatabases, testDatabase, type BindingInput, type DatabaseInput } from '../services/workspace-databases.ts'

const poolSize = { type: 'integer', minimum: 1, maximum: 2147483647 }
const readonly = { type: 'boolean' }
const database = { type: 'object', additionalProperties: false, properties: {
  name: { type: 'string', maxLength: 128, pattern: '\\S' },
  type: { enum: ['postgres', 'mysql'] }, url: { type: 'string', format: 'uri', pattern: '^(postgres(ql)?|mysql)://' },
  poolSize, readonly,
} }
const databaseId = { type: 'string', minLength: 1 }
const session = { type: 'object', required: ['databaseId'], additionalProperties: false, properties: { databaseId } }
const business = { ...session, properties: { databaseId, readonly, poolSize } }
const slot = { type: 'object', properties: { slot: { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,63}$' } } }
type Resource = { Params: { databaseId: string } }
type Agent = { Params: { agentId: string } }
type Slot = { Params: { agentId: string; slot: string } }

export function databaseRoutes(server: FastifyInstance, services: PlatformDatabase) {
  const pool = '/workspaces/:wid/databases'
  const resource = pool + '/:databaseId'
  const sessions = '/agents/:agentId/session-database'
  const databases = '/agents/:agentId/databases'
  server.get(pool, request => listWorkspaceDatabases(services, request.workspaceId))
  server.post<{ Body: DatabaseInput }>(pool, {
    schema: { body: { ...database, required: ['name', 'type', 'url'] } },
  }, request => createDatabase(services, request.workspaceId, request.body))
  server.patch<Resource & { Body: Partial<DatabaseInput> }>(resource, {
    schema: { body: { ...database, minProperties: 1 } },
  }, async (request, reply) => {
    await editDatabase(services, request.workspaceId, request.params.databaseId, request.body)
    return reply.code(204).send()
  })
  server.delete<Resource>(resource, async (request, reply) => {
    await deleteDatabase(services, request.workspaceId, request.params.databaseId)
    return reply.code(204).send()
  })
  server.post<{ Body: Omit<DatabaseInput, 'name'> }>(pool + '/test', {
    schema: { body: { ...database, required: ['type', 'url'] } },
  }, request => probeDatabase(request.body, request.body.readonly))
  server.post<Resource & { Body: Partial<DatabaseInput> }>(resource + '/test', {
    preValidation: async request => { request.body ??= {} }, schema: { body: database },
  }, request => testDatabase(services, request.workspaceId, request.params.databaseId, request.body))

  server.get<Agent>(sessions, request => getSessionDatabase(services.credentials, request.params.agentId))
  server.put<Agent & { Body: { databaseId: string } }>(sessions, { schema: { body: session } }, async (request, reply) => {
    await bindDatabase(services, request.workspaceId, request.params.agentId, 'session', request.body)
    return reply.code(204).send()
  })
  server.delete<Agent>(sessions, async (request, reply) => {
    await bindDatabase(services, request.workspaceId, request.params.agentId, 'session')
    return reply.code(204).send()
  })
  server.get<Agent>(databases, request => listDatabases(services.credentials, request.params.agentId))
  server.put<Slot & { Body: BindingInput }>(databases + '/:slot', { schema: { params: slot, body: business } }, async (request, reply) => {
    await bindDatabase(services, request.workspaceId, request.params.agentId, { slot: request.params.slot }, request.body)
    return reply.code(204).send()
  })
  server.delete<Slot>(databases + '/:slot', { schema: { params: slot } }, async (request, reply) => {
    await bindDatabase(services, request.workspaceId, request.params.agentId, { slot: request.params.slot })
    return reply.code(204).send()
  })
}
