import type { FastifyInstance } from 'fastify'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
import { PlatformError } from '@dsh-cloud/platform'
import { BASE_VERSION, DSH_VERSION } from '@dsh-cloud/platform/profiles'
import { listAgents, listVersions } from '../services/console.ts'
import { createAgent, editAgent } from '../services/agents.ts'
import { editDatabase, listDatabases, setDatabase, testDatabase } from '../services/databases.ts'
import { getSessionDatabase, setSessionDatabase, testSessionDatabase, type SessionBinding } from '../services/session-database.ts'
import { listCredentials, setCredential } from '../services/credentials.ts'
import type { ServerOptions } from '../server.ts'
import { modelRoutes } from './models.ts'

export const maxUploadBytes = 64 * 1024 * 1024
type AgentParams = { id: string }
type SlotParams = AgentParams & { slot: string }
type Binding = { config: DatabaseConfig; readonly?: boolean }
const poolSize = { type: 'integer', minimum: 1 }
const databaseConfig = { type: 'object', required: ['type', 'url'], additionalProperties: false, properties: {
  type: { enum: ['postgres', 'mysql'] },
  url: { type: 'string', format: 'uri', pattern: '^(postgres(ql)?|mysql)://' }, poolSize,
} }
const binding = { type: 'object', required: ['config'], additionalProperties: false, properties: {
  readonly: { type: 'boolean' }, config: databaseConfig,
} }
const sessionBinding = { type: 'object', required: ['config'], additionalProperties: false, properties: {
  config: { anyOf: [{ const: null }, databaseConfig] },
} }
const agentBody = { type: 'object', minProperties: 1, additionalProperties: false, properties: {
  name: { type: 'string', minLength: 1 }, description: { type: 'string', nullable: true },
} }
const slot = { type: 'object', properties: { slot: { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,63}$' } } }

type AdminOptions = Pick<ServerOptions, 'config' | 'db' | 'credentials' | 'apiKeys' | 'versions' | 'adminKey'>

export async function adminRoutes(server: FastifyInstance, options: AdminOptions) {
  const { db, credentials, apiKeys, versions, adminKey } = options
  server.addHook('onRequest', async request => {
    if (request.headers.authorization !== `Bearer ${adminKey}`) throw new PlatformError(401, 'Invalid admin key')
  })
  server.addContentTypeParser('application/gzip', { parseAs: 'buffer', bodyLimit: maxUploadBytes }, (_request, body, done) => done(null, body))
  modelRoutes(server, credentials)
  server.get('/system', async () => ({ nodeVersion: process.versions.node, dshVersion: DSH_VERSION, profileBaseVersion: BASE_VERSION,
    databaseType: options.config.type, maxUploadBytes }))
  server.get('/agents', () => listAgents(db))
  server.get<{ Params: AgentParams }>('/agents/:id', async request => (await listAgents(db, request.params.id))[0])
  server.post<{ Body: { name: string; description?: string } }>('/agents', {
    schema: { body: { ...agentBody, required: ['name'] } },
  }, async request => {
    const agent = await createAgent(options, request.body.name, request.body.description)
    return (await listAgents(db, agent.id))[0]
  })
  server.patch<{ Params: AgentParams; Body: { name?: string; description?: string | null } }>('/agents/:id', {
    schema: { body: agentBody },
  }, async (request, reply) => {
    await editAgent(db, request.params.id, request.body)
    return reply.code(204).send()
  })

  async function detail(id: string, vid: string) {
    const [version] = await listVersions(db, id, vid)
    if (!version) throw new PlatformError(404, 'Version not found')
    return version
  }
  server.get<{ Params: AgentParams }>('/agents/:id/versions', request => listVersions(db, request.params.id))
  server.post<{ Params: AgentParams; Body: Buffer }>('/agents/:id/versions', async (request, reply) => {
    let archive = request.body
    let summary: string | undefined
    const header = request.headers['x-version-summary']
    if (typeof header === 'string') {
      try { summary = decodeURIComponent(header) }
      catch { throw new PlatformError(400, 'Invalid x-version-summary encoding') }
    }
    if (request.isMultipart()) {
      for await (const part of request.parts()) {
        if (part.type === 'file') archive = await part.toBuffer()
        else if (part.fieldname === 'summary') summary = String(part.value)
      }
    }
    if (!Buffer.isBuffer(archive)) throw new PlatformError(400, 'Upload a profile .tgz using application/gzip or multipart/form-data')
    const versionId = await versions.upload(request.params.id, archive, summary)
    return reply.code(201).send(await detail(request.params.id, versionId))
  })
  server.get<{ Params: { id: string; vid: string } }>('/agents/:id/versions/:vid', request => detail(request.params.id, request.params.vid))
  server.post<{ Params: { id: string; vid: string } }>('/agents/:id/versions/:vid/activate', async request => {
    await versions.activate(request.params.id, request.params.vid)
    return { activeVersionId: request.params.vid }
  })
  server.get<{ Params: AgentParams }>('/agents/:id/credentials', request => listCredentials(credentials, request.params.id))
  server.put<{ Params: { id: string; ref: string }; Body: { value: string } }>('/agents/:id/credentials/:ref', {
    schema: { body: { type: 'object', required: ['value'], properties: { value: { type: 'string', minLength: 1 } }, additionalProperties: false } },
  }, async (request, reply) => {
    await setCredential(credentials, request.params.id, request.params.ref, request.body.value)
    return reply.code(204).send()
  })
  server.delete<{ Params: { id: string; ref: string } }>('/agents/:id/credentials/:ref', async (request, reply) => {
    await setCredential(credentials, request.params.id, request.params.ref)
    return reply.code(204).send()
  })
  server.get<{ Params: AgentParams }>('/agents/:id/session-database', request => getSessionDatabase(options, request.params.id))
  server.post<{ Params: AgentParams; Body: SessionBinding | null }>('/agents/:id/session-database/test', {
    preValidation: async request => { request.body ??= null },
    schema: { body: { anyOf: [{ const: null }, sessionBinding] } },
  }, request => testSessionDatabase(options, request.params.id, request.body))
  server.put<{ Params: AgentParams; Body: SessionBinding }>('/agents/:id/session-database', {
    schema: { body: sessionBinding },
  }, async (request, reply) => {
    await setSessionDatabase(options, request.params.id, request.body)
    return reply.code(204).send()
  })
  server.get<{ Params: AgentParams }>('/agents/:id/databases', request => listDatabases(credentials, request.params.id))
  server.post<{ Params: SlotParams; Body: Binding | null }>('/agents/:id/databases/:slot/test', {
    preValidation: async request => { request.body ??= null },
    schema: { params: slot, body: { anyOf: [{ type: 'null' }, binding] } },
  }, request => testDatabase(credentials, request.params.id, request.params.slot, request.body))
  server.patch<{ Params: SlotParams; Body: { poolSize?: number; readonly?: boolean } }>('/agents/:id/databases/:slot', {
    schema: { params: slot, body: { type: 'object', minProperties: 1, additionalProperties: false,
      properties: { poolSize, readonly: { type: 'boolean' } } } },
  }, async (request, reply) => {
    await editDatabase(credentials, request.params.id, request.params.slot, request.body)
    return reply.code(204).send()
  })
  server.put<{ Params: SlotParams; Body: Binding }>('/agents/:id/databases/:slot', {
    schema: { params: slot, body: binding },
  }, async (request, reply) => {
    await setDatabase(credentials, request.params.id, request.params.slot, request.body.config, request.body.readonly)
    return reply.code(204).send()
  })
  server.delete<{ Params: { id: string; slot: string } }>('/agents/:id/databases/:slot', async (request, reply) => {
    await setDatabase(credentials, request.params.id, request.params.slot)
    return reply.code(204).send()
  })
  server.get<{ Params: AgentParams }>('/agents/:id/api-keys', (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return apiKeys.list(request.params.id)
  })
  server.post<{ Params: AgentParams; Body: { name?: string } }>('/agents/:id/api-keys', {
    preValidation: async request => { request.body ??= {} },
    schema: { body: { type: 'object', additionalProperties: false, properties: { name: { type: 'string', maxLength: 128 } } } },
  }, (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return apiKeys.issue(request.params.id, request.body.name)
  })
  server.delete<{ Params: { id: string }; Body: { keyId: string } }>('/agents/:id/api-keys', {
    schema: { body: { type: 'object', required: ['keyId'], properties: { keyId: { type: 'string' } } } },
  }, async (request, reply) => {
    await apiKeys.revoke(request.params.id, request.body.keyId)
    return reply.code(204).send()
  })
}
