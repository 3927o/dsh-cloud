import type { FastifyInstance } from 'fastify'
import type { ServerOptions } from '../server.ts'
import { conversationRoutes } from '../conversation.ts'

export async function playgroundRoutes(server: FastifyInstance, services: ServerOptions) {
  conversationRoutes(server, services, request => (request.params as { agentId: string }).agentId, 'viewer')
}
