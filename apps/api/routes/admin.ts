import type { FastifyInstance } from 'fastify'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
import { PlatformError, type PlatformStore } from '@dsh-cloud/platform'
import type { VersionService } from '../version-service.ts'

export async function adminRoutes(server: FastifyInstance, { store, versions, adminKey }: { store: PlatformStore; versions: VersionService; adminKey: string }) {
  server.addHook('onRequest', async request => {
    if (request.headers.authorization !== `Bearer ${adminKey}`) throw new PlatformError(401, 'Invalid admin key')
  })
  server.addContentTypeParser('application/gzip', { parseAs: 'buffer', bodyLimit: 64 * 1024 * 1024 }, (_request, body, done) => done(null, body))
  server.post<{ Body: { name: string } }>('/agents', { schema: { body: { type: 'object', required: ['name'], properties: { name: { type: 'string', minLength: 1 } }, additionalProperties: false } } }, request => store.createAgent(request.body.name))
  server.post<{ Params: { id: string }; Body: Buffer }>('/agents/:id/versions', async (request, reply) => {
    const archive = request.isMultipart() ? await (await request.file())?.toBuffer() : request.body
    if (!Buffer.isBuffer(archive)) throw new PlatformError(400, 'Upload a profile .tgz using application/gzip or multipart/form-data')
    return reply.code(201).send(await versions.upload(request.params.id, archive))
  })
  server.get<{ Params: { id: string; vid: string } }>('/agents/:id/versions/:vid', request => store.version(request.params.id, request.params.vid))
  server.post<{ Params: { id: string; vid: string } }>('/agents/:id/versions/:vid/activate', async request => {
    await store.activate(request.params.id, request.params.vid)
    return { activeVersionId: request.params.vid }
  })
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
  server.put<{ Params: { id: string; slot: string }; Body: { config: DatabaseConfig; readonly?: boolean } }>('/agents/:id/databases/:slot', {
    schema: { body: { type: 'object', required: ['config'], additionalProperties: false, properties: {
      readonly: { type: 'boolean' }, config: { oneOf: [
        { type: 'object', required: ['type', 'path'], additionalProperties: false, properties: { type: { const: 'sqlite' }, path: { type: 'string', minLength: 1 } } },
        { type: 'object', required: ['type', 'url'], additionalProperties: false, properties: { type: { enum: ['postgres', 'mysql'] }, url: { type: 'string', minLength: 1 }, poolSize: { type: 'integer', minimum: 1 } } },
      ] },
    } } },
  }, async (request, reply) => {
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(request.params.slot)) throw new PlatformError(400, 'Invalid database slot')
    await store.setDatabase(request.params.id, request.params.slot, request.body.config, request.body.readonly)
    return reply.code(204).send()
  })
  server.delete<{ Params: { id: string; slot: string } }>('/agents/:id/databases/:slot', async (request, reply) => {
    await store.setDatabase(request.params.id, request.params.slot)
    return reply.code(204).send()
  })
  server.post<{ Params: { id: string } }>('/agents/:id/api-keys', request => store.issueKey(request.params.id))
  server.delete<{ Params: { id: string }; Body: { keyId: string } }>('/agents/:id/api-keys', {
    schema: { body: { type: 'object', required: ['keyId'], properties: { keyId: { type: 'string' } } } },
  }, async (request, reply) => {
    await store.revokeKey(request.params.id, request.body.keyId)
    return reply.code(204).send()
  })
}
