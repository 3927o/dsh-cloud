import type { FastifyInstance } from 'fastify'
import { PlatformError } from '@dsh-cloud/platform'
import { BASE_VERSION, DSH_VERSION } from '@dsh-cloud/platform/profiles'
import { listAgents, listVersions } from '../services/console.ts'
import { createAgent, editAgent } from '../services/agents.ts'
import { listCredentials, setCredential } from '../services/credentials.ts'
import type { ServerOptions } from '../server.ts'

export const maxUploadBytes = 64 * 1024 * 1024
type AgentParams = { agentId: string }
const agentBody = { type: 'object', minProperties: 1, additionalProperties: false, properties: {
  name: { type: 'string', minLength: 1 }, description: { type: 'string', nullable: true },
} }

export function agentRoutes(server: FastifyInstance, options: ServerOptions) {
  const { db, credentials, apiKeys, versions } = options
  server.addContentTypeParser('application/gzip', { parseAs: 'buffer', bodyLimit: maxUploadBytes }, (_request, body, done) => done(null, body))
  server.get('/system', async () => ({ nodeVersion: process.versions.node, dshVersion: DSH_VERSION, profileBaseVersion: BASE_VERSION,
    databaseType: options.config.type, maxUploadBytes }))
  server.get('/workspaces/:wid/agents', request => listAgents(db, request.workspaceId))
  server.get<{ Params: AgentParams }>('/agents/:agentId', async request => (await listAgents(db, request.workspaceId, request.params.agentId))[0])
  server.post<{ Body: { name: string; description?: string } }>('/workspaces/:wid/agents', {
    config: { role: 'member' },
    schema: { body: { ...agentBody, required: ['name'] } },
  }, async request => {
    const agent = await createAgent(db, request.workspaceId, request.body.name, request.body.description)
    return (await listAgents(db, request.workspaceId, agent.id))[0]
  })
  server.patch<{ Params: AgentParams; Body: { name?: string; description?: string | null } }>('/agents/:agentId', {
    schema: { body: agentBody },
  }, async (request, reply) => {
    await editAgent(db, request.params.agentId, request.body)
    return reply.code(204).send()
  })

  async function detail(id: string, vid: string) {
    const [version] = await listVersions(db, id, vid)
    if (!version) throw new PlatformError(404, 'Version not found')
    return version
  }
  server.get<{ Params: AgentParams }>('/agents/:agentId/versions', request => listVersions(db, request.params.agentId))
  server.post<{ Params: AgentParams; Body: Buffer }>('/agents/:agentId/versions', async (request, reply) => {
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
    const versionId = await versions.upload(request.params.agentId, archive, summary)
    return reply.code(201).send(await detail(request.params.agentId, versionId))
  })
  server.get<{ Params: { agentId: string; vid: string } }>('/agents/:agentId/versions/:vid', request => detail(request.params.agentId, request.params.vid))
  server.post<{ Params: { agentId: string; vid: string } }>('/agents/:agentId/versions/:vid/activate', async request => {
    await versions.activate(request.params.agentId, request.params.vid)
    return { activeVersionId: request.params.vid }
  })
  server.get<{ Params: AgentParams }>('/agents/:agentId/credentials', request => listCredentials(credentials, request.params.agentId))
  server.put<{ Params: { agentId: string; ref: string }; Body: { value: string } }>('/agents/:agentId/credentials/:ref', {
    schema: { body: { type: 'object', required: ['value'], properties: { value: { type: 'string', minLength: 1 } }, additionalProperties: false } },
  }, async (request, reply) => {
    await setCredential(credentials, request.params.agentId, request.params.ref, request.body.value)
    return reply.code(204).send()
  })
  server.delete<{ Params: { agentId: string; ref: string } }>('/agents/:agentId/credentials/:ref', async (request, reply) => {
    await setCredential(credentials, request.params.agentId, request.params.ref)
    return reply.code(204).send()
  })
  server.get<{ Params: AgentParams }>('/agents/:agentId/api-keys', { config: { role: 'member' } }, request => apiKeys.list(request.params.agentId))
  server.post<{ Params: AgentParams; Body: { name?: string } }>('/agents/:agentId/api-keys', {
    preValidation: async request => { request.body ??= {} },
    schema: { body: { type: 'object', additionalProperties: false, properties: { name: { type: 'string', maxLength: 128 } } } },
  }, request => apiKeys.issue(request.params.agentId, request.body.name))
  server.delete<{ Params: { agentId: string }; Body: { keyId: string } }>('/agents/:agentId/api-keys', {
    schema: { body: { type: 'object', required: ['keyId'], properties: { keyId: { type: 'string' } } } },
  }, async (request, reply) => {
    await apiKeys.revoke(request.params.agentId, request.body.keyId)
    return reply.code(204).send()
  })
}
