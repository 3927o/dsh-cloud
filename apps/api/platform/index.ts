import type { FastifyInstance } from 'fastify'
import type { Role } from '@dsh-cloud/contracts'
import { PlatformError } from '@dsh-cloud/platform'
import { requireAgent } from '@dsh-cloud/platform-database'
import type { ApiServices } from '../server.ts'
import { authenticate, type Identity } from '../services/auth.ts'
import { requireRole } from '../services/workspaces.ts'
import { authRoutes } from './auth.ts'
import { workspaceRoutes } from './workspaces.ts'
import { databaseRoutes } from './databases.ts'
import { modelRoutes } from './models.ts'
import { agentRoutes } from './agents.ts'
import { playgroundRoutes } from './playground.ts'
import { traceRoutes } from './traces.ts'

declare module 'fastify' {
  interface FastifyContextConfig { public?: boolean; role?: Role }
  interface FastifyRequest { identity: Identity; workspaceId: string }
}

export async function platformRoutes(server: FastifyInstance, options: ApiServices) {
  const { db, cookieSecure } = options
  server.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const read = request.method === 'GET' || request.method === 'HEAD'
    const origin = (cookieSecure ? 'https' : request.protocol) + '://' + request.host
    if (!read && request.headers.origin !== origin) throw new PlatformError(403, '请从同源控制台提交请求。')
    const { config } = request.routeOptions
    if (config.public) return
    const token = request.headers.cookie?.match(/(?:^|;\s*)dsh_session=([^;]+)/)?.[1]
    request.identity = await authenticate(db, token)
    const { wid, agentId } = request.params as { wid?: string; agentId?: string }
    if (wid === undefined && agentId === undefined) return
    request.workspaceId = await db.read(async m => {
      const workspaceId = wid ?? (await requireAgent(m, agentId!)).workspace_id
      const minimum = config.role ?? (read ? 'viewer' : wid !== undefined ? 'owner' : 'member')
      await requireRole(m, workspaceId, request.identity.user.id, minimum)
      return workspaceId
    })
  })
  server.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    if (error.statusCode && error.statusCode < 500) return reply.send(error)
    request.log.error({ name: error.name }, 'Platform request failed')
    return reply.code(500).send({ message: '平台操作失败，请检查服务状态。' })
  })
  authRoutes(server, options)
  workspaceRoutes(server, options)
  modelRoutes(server, options)
  databaseRoutes(server, options)
  agentRoutes(server, options)
  traceRoutes(server, options)
  await server.register(playgroundRoutes, { ...options, prefix: '/agents/:agentId/playground' })
}
