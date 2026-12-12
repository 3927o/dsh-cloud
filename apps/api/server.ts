import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import multipart from '@fastify/multipart'
import type { DatabaseAccess } from '@dsh-cloud/database-client'
import type { PlatformStore } from '@dsh-cloud/platform'
import type { RunService } from './run-service.ts'
import type { VersionService } from './version-service.ts'
import { runRoutes } from './routes/runs.ts'
import { adminRoutes, maxUploadBytes } from './routes/admin.ts'

export interface ServerOptions {
  runs: RunService; store: PlatformStore; versions: VersionService; sessionDb: DatabaseAccess; adminKey: string
  logger?: boolean; corsOrigins?: string[]
}
export async function createServer({ logger = true, corsOrigins = [], ...services }: ServerOptions) {
  if (!services.adminKey) throw new Error('PLATFORM_ADMIN_KEY is required')
  const server = Fastify({ logger: logger ? { level: 'info', redact: ['req.headers.authorization'] } : false })
  if (corsOrigins.length) await server.register(cors, { origin: corsOrigins, methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] })
  await server.register(multipart, { limits: { files: 1, fileSize: maxUploadBytes } })
  await server.register(runRoutes, { ...services, prefix: '/v1' })
  await server.register(adminRoutes, { ...services, prefix: '/admin' })
  server.get('/health', async () => ({ status: 'ok', service: 'api' }))
  server.get('/console', (_request, reply) => reply.redirect('/console/'))
  await server.register(fastifyStatic, { prefix: '/console/', root: fileURLToPath(new URL('../web/dist/', import.meta.url)) })
  return server
}
