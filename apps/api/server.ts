/** HTTP application. Its dependency graph contains only contracts and storage. */
import Fastify from 'fastify'
import cors from '@fastify/cors'
import type { RunService } from './run-service.ts'
import { runRoutes } from './routes/runs.ts'

export interface ServerOptions {
  runs: RunService
  logger?: boolean
  /** Browser origins allowed by CORS; empty disables CORS. */
  corsOrigins?: string[]
}

export async function createServer({ runs, logger = true, corsOrigins = [] }: ServerOptions) {
  const server = Fastify({
    logger: logger ? { level: 'info', transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss Z' } } } : false,
  })
  if (corsOrigins.length) await server.register(cors, { origin: corsOrigins, credentials: true })
  await server.register(runRoutes, { runs })
  return server
}
