import type { FastifyInstance, FastifyRequest } from 'fastify'
import { PlatformError } from '@dsh-cloud/platform'
import type { RunRequest } from '@dsh-cloud/contracts'
import { createSession } from './services/agents.ts'
import type { ServerOptions } from './server.ts'
import { modelSelection } from './schemas.ts'
import { streamRun } from './services/sse.ts'

export const inputSchema = { type: 'object', required: ['input'], additionalProperties: false,
  properties: { model: modelSelection, input: { type: 'string', minLength: 1 }, context: {}, requestId: { type: 'string', minLength: 1, maxLength: 128 } } }
const cursorSchema = { type: 'object', properties: { after: { type: 'integer', minimum: 0 } } }

export function conversationRoutes(server: FastifyInstance, { runs, db }: Pick<ServerOptions, 'runs' | 'db'>,
  agentId: (request: FastifyRequest) => string, role?: 'viewer') {
  const streams = new Set<() => void>()
  server.addHook('preClose', async () => { for (const close of streams) close() })
  const config = { role }
  server.post('/sessions', { config }, request => createSession(db, agentId(request)))
  server.post<{ Params: { id: string }; Body: RunRequest }>('/sessions/:id/runs', { config, schema: { body: inputSchema } }, async (request, reply) => {
    return reply.code(202).send(await runs.submit(agentId(request), request.params.id, request.body))
  })
  server.post<{ Params: { id: string } }>('/runs/:id/cancel', { config }, request => runs.cancel(agentId(request), request.params.id))
  server.get<{ Params: { id: string }; Querystring: { after?: number } }>('/runs/:id/events', { schema: { querystring: cursorSchema } }, async (request, reply) => {
    const run = await runs.getRun(agentId(request), request.params.id)
    const rawCursor = request.query.after ?? request.headers['last-event-id'] ?? 0
    const cursor = Number(rawCursor)
    if (Array.isArray(rawCursor) || !Number.isSafeInteger(cursor) || cursor < 0 || cursor > run.lastEventSeq) throw new PlatformError(400, 'Invalid event cursor')
    await streamRun(server, reply, runs, run.id, cursor, streams)
  })
}
