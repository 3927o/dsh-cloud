import type { FastifyInstance, FastifyRequest } from 'fastify'
import { PlatformError } from '@dsh-cloud/platform'
import type { RunRequest } from '@dsh-cloud/contracts'
import { conversationRoutes, inputSchema } from '../conversation.ts'
import { sessionHistory } from '../services/sessions.ts'
import type { ServerOptions } from '../server.ts'

export async function runRoutes(server: FastifyInstance, { runs, db, apiKeys, credentials }: Pick<ServerOptions, 'runs' | 'db' | 'apiKeys' | 'credentials'>) {
  const history = sessionHistory(credentials)
  server.addHook('onClose', () => history.close())
  const identities = new WeakMap<FastifyRequest, string>()
  const agentId = (request: FastifyRequest) => identities.get(request)!
  const invokes = new Set<AbortController>()
  server.addHook('preClose', async () => { for (const controller of invokes) controller.abort() })
  server.addHook('onRequest', async request => {
    const key = request.headers.authorization?.replace(/^Bearer /, '')
    const id = key ? await apiKeys.authenticate(key) : undefined
    if (!id) throw new PlatformError(401, 'Invalid Agent API key')
    identities.set(request, id)
  })
  conversationRoutes(server, { runs, db }, agentId)
  server.post<{ Params: { id: string }; Body: RunRequest }>('/sessions/:id/invoke', { schema: { body: inputSchema } }, async (request, reply) => {
    const controller = new AbortController()
    invokes.add(controller)
    const disconnect = () => controller.abort()
    reply.raw.on('close', disconnect)
    try { return await runs.invoke(agentId(request), request.params.id, request.body, controller.signal) }
    finally { invokes.delete(controller); reply.raw.off('close', disconnect) }
  })
  server.get<{ Params: { id: string } }>('/runs/:id', request => runs.getRun(agentId(request), request.params.id))
  server.get<{ Params: { id: string }; Querystring: { after?: number; limit?: number } }>('/sessions/:id/events', {
    schema: { querystring: { type: 'object', properties: { after: { type: 'integer', minimum: -1 }, limit: { type: 'integer', minimum: 1, maximum: 1000 } } } },
  }, async request => {
    const rows = await history.events(agentId(request), request.params.id, request.query.after ?? -1, request.query.limit)
    return { events: rows.map(row => JSON.parse(row.event)), nextAfter: rows.at(-1)?.seq ?? request.query.after ?? -1 }
  })
}
