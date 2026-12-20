import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import multipart from '@fastify/multipart'
import type { PlatformDatabase } from '@dsh-cloud/platform-database'
import type { ApiKeyService } from './services/api-keys.ts'
import type { RunService } from './services/runs.ts'
import type { VersionService } from './services/versions.ts'
import { sessionHistory, type SessionHistory } from './services/sessions.ts'
import { runRoutes } from './runtime/index.ts'
import { platformRoutes } from './platform/index.ts'
import { maxUploadBytes } from './platform/agents.ts'

export interface ServerOptions extends PlatformDatabase {
  apiKeys: ApiKeyService
  runs: RunService
  versions: VersionService
  cookieSecure?: boolean
  logger?: boolean; corsOrigins?: string[]
}
export interface ApiServices extends ServerOptions { history: SessionHistory }

export async function createServer({ logger = true, corsOrigins = [], ...options }: ServerOptions) {
  const server = Fastify({ logger: logger ? { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'] } : false })
  if (corsOrigins.length) await server.register(cors, { origin: corsOrigins, methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] })
  await server.register(multipart, { limits: { files: 1, fileSize: maxUploadBytes } })
  const services = { ...options, history: sessionHistory(options.credentials) }
  server.addHook('onClose', () => services.history.close())
  await server.register(runRoutes, { ...services, prefix: '/v1' })
  await server.register(platformRoutes, { ...services, prefix: '/platform' })
  server.get('/health', async () => ({ status: 'ok', service: 'api' }))
  server.get('/console', (_request, reply) => reply.redirect('/console/'))
  await server.register(fastifyStatic, { prefix: '/console/', root: fileURLToPath(new URL('../web/dist/', import.meta.url)) })
  return server
}
