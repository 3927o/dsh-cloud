import type { FastifyInstance } from 'fastify'
import { openBusinessDatabase, type ServerDatabaseConfig } from '@dsh-cloud/database-client'
import { listAgents, listVersions, PlatformError, type PlatformStore } from '@dsh-cloud/platform'
import { BASE_VERSION, DSH_VERSION } from '@dsh-cloud/platform/profiles'
import { databaseConfig } from '@dsh-cloud/config'
import type { VersionService } from '../version-service.ts'

export const maxUploadBytes = 64 * 1024 * 1024
type AgentParams = { id: string }
type SlotParams = AgentParams & { slot: string }
type Binding = { config: ServerDatabaseConfig; readonly?: boolean }
const poolSize = { type: 'integer', minimum: 1 }
const binding = { type: 'object', required: ['config'], additionalProperties: false, properties: {
  readonly: { type: 'boolean' },
  config: { type: 'object', required: ['type', 'url'], additionalProperties: false, properties: {
    type: { enum: ['postgres', 'mysql'] },
    url: { type: 'string', format: 'uri', pattern: '^(postgres(ql)?|mysql)://' }, poolSize,
  } },
} }
const agentBody = { type: 'object', minProperties: 1, additionalProperties: false, properties: {
  name: { type: 'string', minLength: 1 }, description: { type: 'string', nullable: true },
} }
const slot = { type: 'object', properties: { slot: { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,63}$' } } }

export async function adminRoutes(server: FastifyInstance, { store, versions, adminKey }: { store: PlatformStore; versions: VersionService; adminKey: string }) {
  server.addHook('onRequest', async request => {
    if (request.headers.authorization !== `Bearer ${adminKey}`) throw new PlatformError(401, 'Invalid admin key')
  })
  server.addContentTypeParser('application/gzip', { parseAs: 'buffer', bodyLimit: maxUploadBytes }, (_request, body, done) => done(null, body))
  server.get('/system', async () => ({ nodeVersion: process.versions.node, dshVersion: DSH_VERSION, profileBaseVersion: BASE_VERSION,
    databaseType: databaseConfig().type, maxUploadBytes }))
  server.get('/agents', () => listAgents(store))
  server.get<{ Params: AgentParams }>('/agents/:id', async request => (await listAgents(store, request.params.id))[0])
  server.post<{ Body: { name: string; description?: string } }>('/agents', {
    schema: { body: { ...agentBody, required: ['name'] } },
  }, async request => {
    const agent = await store.createAgent(request.body.name, request.body.description)
    return (await listAgents(store, agent.id))[0]
  })
  server.patch<{ Params: AgentParams; Body: { name?: string; description?: string | null } }>('/agents/:id', {
    schema: { body: agentBody },
  }, async (request, reply) => {
    await store.editAgent(request.params.id, request.body)
    return reply.code(204).send()
  })

  async function detail(id: string, vid: string) {
    const [version] = await listVersions(store, id, vid)
    if (!version) throw new PlatformError(404, 'Version not found')
    return version
  }
  server.get<{ Params: AgentParams }>('/agents/:id/versions', request => listVersions(store, request.params.id))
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
    await store.activate(request.params.id, request.params.vid)
    return { activeVersionId: request.params.vid }
  })
  server.get<{ Params: AgentParams }>('/agents/:id/credentials', request => store.credentials(request.params.id))
  server.put<{ Params: { id: string; ref: string }; Body: { value: string } }>('/agents/:id/credentials/:ref', {
    schema: { body: { type: 'object', required: ['value'], properties: { value: { type: 'string', minLength: 1 } }, additionalProperties: false } },
  }, async (request, reply) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(request.params.ref)) throw new PlatformError(400, 'Invalid credential reference')
    await store.setCredential(request.params.id, request.params.ref, request.body.value)
    return reply.code(204).send()
  })
  server.delete<{ Params: { id: string; ref: string } }>('/agents/:id/credentials/:ref', async (request, reply) => {
    await store.setCredential(request.params.id, request.params.ref)
    return reply.code(204).send()
  })
  server.get<{ Params: AgentParams }>('/agents/:id/databases', request => store.databases(request.params.id))
  server.post<{ Params: SlotParams; Body: Binding | null }>('/agents/:id/databases/:slot/test', {
    preValidation: async request => { request.body ??= null },
    schema: { params: slot, body: { anyOf: [{ type: 'null' }, binding] } },
  }, async request => {
    const { id, slot } = request.params
    const { config, readonly = false } = request.body ?? await store.database(id, slot)
    const start = Date.now()
    try {
      const db = await openBusinessDatabase(config, readonly, true)
      try { await db.query('SELECT 1') } finally { await db.close() }
      return { ok: true, latencyMs: Date.now() - start, type: config.type, readonly }
    } catch {
      return { ok: false, latencyMs: Date.now() - start, type: config.type, readonly, error: '连接失败，请检查地址、凭据和访问权限' }
    }
  })
  server.patch<{ Params: SlotParams; Body: { poolSize?: number; readonly?: boolean } }>('/agents/:id/databases/:slot', {
    schema: { params: slot, body: { type: 'object', minProperties: 1, additionalProperties: false,
      properties: { poolSize, readonly: { type: 'boolean' } } } },
  }, async (request, reply) => {
    await store.editDatabase(request.params.id, request.params.slot, request.body)
    return reply.code(204).send()
  })
  server.put<{ Params: SlotParams; Body: Binding }>('/agents/:id/databases/:slot', {
    schema: { params: slot, body: binding },
  }, async (request, reply) => {
    await store.setDatabase(request.params.id, request.params.slot, request.body.config, request.body.readonly)
    return reply.code(204).send()
  })
  server.delete<{ Params: { id: string; slot: string } }>('/agents/:id/databases/:slot', async (request, reply) => {
    await store.setDatabase(request.params.id, request.params.slot)
    return reply.code(204).send()
  })
  server.get<{ Params: AgentParams }>('/agents/:id/api-keys', (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return store.apiKeys(request.params.id)
  })
  server.post<{ Params: AgentParams; Body: { name?: string } }>('/agents/:id/api-keys', {
    preValidation: async request => { request.body ??= {} },
    schema: { body: { type: 'object', additionalProperties: false, properties: { name: { type: 'string', maxLength: 128 } } } },
  }, (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return store.issueKey(request.params.id, request.body.name)
  })
  server.delete<{ Params: { id: string }; Body: { keyId: string } }>('/agents/:id/api-keys', {
    schema: { body: { type: 'object', required: ['keyId'], properties: { keyId: { type: 'string' } } } },
  }, async (request, reply) => {
    await store.revokeKey(request.params.id, request.body.keyId)
    return reply.code(204).send()
  })
}
