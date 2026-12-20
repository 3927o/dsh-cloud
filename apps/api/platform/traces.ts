import type { FastifyInstance } from 'fastify'
import type { SessionQuery } from '@dsh-cloud/contracts'
import type { ApiServices } from '../server.ts'
import { listSessions, sessionTrace } from '../services/traces.ts'

export function traceRoutes(server: FastifyInstance, { db, history }: ApiServices) {
  server.get<{ Params: { agentId: string }; Querystring: SessionQuery }>('/agents/:agentId/sessions', {
    config: { role: 'member' },
    schema: { querystring: { type: 'object', properties: {
      q: { type: 'string', maxLength: 256 }, hasIssue: { type: 'boolean' },
      page: { type: 'integer', minimum: 1, maximum: 2147483647 }, limit: { type: 'integer', minimum: 1, maximum: 100 },
    } } },
  }, request => listSessions(db, request.params.agentId, request.query))

  server.get<{ Params: { agentId: string; sessionId: string } }>('/agents/:agentId/sessions/:sessionId/trace', {
    config: { role: 'member' },
  }, request => sessionTrace(db, history, request.params.agentId, request.params.sessionId))
}
