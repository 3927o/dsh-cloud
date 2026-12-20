import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { SessionQuery } from '@dsh-cloud/contracts'
import type { ApiServices } from '../server.ts'
import { listSessions, sessionTrace } from '../services/traces.ts'

export function traceRoutes(server: FastifyInstance, { db, history }: ApiServices) {
  server.get<{ Params: { agentId: string }; Querystring: SessionQuery }>('/agents/:agentId/sessions', {
    config: { role: 'member' },
    // The search term can contain private session input.
    logSerializers: {
      req: ({ method, url, host, ip, socket, headers }: FastifyRequest) => ({
        method, url: url.split('?', 1)[0], host, remoteAddress: ip, remotePort: socket.remotePort, version: headers['accept-version'],
      }),
    },
    schema: { querystring: { type: 'object', properties: {
      q: { type: 'string', maxLength: 256 }, hasIssue: { type: 'boolean' },
      page: { type: 'integer', minimum: 1, maximum: 2147483647 }, limit: { type: 'integer', minimum: 1, maximum: 100 },
    } } },
  }, request => listSessions(db, request.params.agentId, request.query))

  server.get<{ Params: { agentId: string; sessionId: string } }>('/agents/:agentId/sessions/:sessionId/trace', {
    config: { role: 'member' },
  }, request => sessionTrace(db, history, request.params.agentId, request.params.sessionId))
}
