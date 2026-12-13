import type { FastifyInstance, FastifyRequest } from 'fastify'
import { requireSession } from '@dsh-cloud/database'
import { SessionRepository } from '@dsh-cloud/database/session'
import { PlatformError } from '@dsh-cloud/platform'
import type { RunRequest } from '@dsh-cloud/contracts'
import { createSession } from '../services/agents.ts'
import type { ServerOptions } from '../server.ts'
import { streamRun } from './sse.ts'

const inputSchema = { type: 'object', required: ['input'], additionalProperties: false,
  properties: { input: { type: 'string', minLength: 1 }, context: {}, requestId: { type: 'string', minLength: 1, maxLength: 128 } } }
const cursorSchema = { type: 'object', properties: { after: { type: 'integer', minimum: 0 } } }

export async function runRoutes(server: FastifyInstance, { runs, db, apiKeys, sessionDb }: Pick<ServerOptions, 'runs' | 'db' | 'apiKeys' | 'sessionDb'>) {
  const identities = new WeakMap<FastifyRequest, string>()
  const agentId = (request: FastifyRequest) => identities.get(request)!
  const streams = new Set<() => void>()
  const invokes = new Set<AbortController>()
  server.addHook('preClose', async () => { for (const close of streams) close(); for (const controller of invokes) controller.abort() })
  server.addHook('onRequest', async request => {
    const key = request.headers.authorization?.replace(/^Bearer /, '')
    const id = key ? await apiKeys.authenticate(key) : undefined
    if (!id) throw new PlatformError(401, 'Invalid Agent API key')
    identities.set(request, id)
  })
  server.post('/sessions', request => createSession(db, agentId(request)))
  server.post<{ Params: { id: string }; Body: RunRequest }>('/sessions/:id/runs', { schema: { body: inputSchema } }, async (request, reply) => {
    return reply.code(202).send(await runs.submit(agentId(request), request.params.id, request.body))
  })
  server.post<{ Params: { id: string }; Body: RunRequest }>('/sessions/:id/invoke', { schema: { body: inputSchema } }, async (request, reply) => {
    const controller = new AbortController()
    invokes.add(controller)
    const disconnect = () => controller.abort()
    reply.raw.on('close', disconnect)
    try { return await runs.invoke(agentId(request), request.params.id, request.body, controller.signal) }
    finally { invokes.delete(controller); reply.raw.off('close', disconnect) }
  })
  server.get<{ Params: { id: string } }>('/runs/:id', request => runs.getRun(agentId(request), request.params.id))
  server.post<{ Params: { id: string } }>('/runs/:id/cancel', request => runs.cancel(agentId(request), request.params.id))
  server.get<{ Params: { id: string }; Querystring: { after?: number } }>('/runs/:id/events', { schema: { querystring: cursorSchema } }, async (request, reply) => {
    const run = await runs.getRun(agentId(request), request.params.id)
    const rawCursor = request.query.after ?? request.headers['last-event-id'] ?? 0
    const cursor = Number(rawCursor)
    if (Array.isArray(rawCursor) || !Number.isSafeInteger(cursor) || cursor < 0 || cursor > run.lastEventSeq) throw new PlatformError(400, 'Invalid event cursor')
    await streamRun(server, reply, runs, run.id, cursor, streams)
  })
  server.get<{ Params: { id: string }; Querystring: { after?: number; limit?: number } }>('/sessions/:id/events', {
    schema: { querystring: { type: 'object', properties: { after: { type: 'integer', minimum: -1 }, limit: { type: 'integer', minimum: 1, maximum: 1000 } } } },
  }, async request => {
    await db.read(m => requireSession(m, agentId(request), request.params.id))
    const rows = await sessionDb.read(m => new SessionRepository(m).eventsAfter(request.params.id, request.query.after ?? -1, request.query.limit ?? 200))
    return { events: rows.map(row => JSON.parse(row.event)), nextAfter: rows.at(-1)?.seq ?? request.query.after ?? -1 }
  })
}
