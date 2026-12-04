/** Submit durable runs and observe replayable run events; no request owns Agent execution. */
import type { FastifyInstance } from 'fastify'
import { isTerminalRun, type RunRequest, type RunStreamEvent } from '@dsh-cloud/contracts'
import { SessionBusyError, SubmissionConflictError, type RunService } from '../run-service.ts'

const key = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$' }
const runParams = { type: 'object', required: ['runId'], properties: { runId: { type: 'string', format: 'uuid' } } }
const runEventsQuery = {
  type: 'object', additionalProperties: false,
  properties: { after: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } },
}
interface RunParams { Params: { runId: string } }
interface RunEventsRequest extends RunParams { Querystring: { after?: number } }

export async function runRoutes(server: FastifyInstance, { runs }: { runs: RunService }) {
  const streams = new Set<() => void>()
  // Close observations before Fastify waits for active connections during shutdown.
  server.addHook('preClose', async () => { for (const close of streams) close() })

  server.post<{ Body: RunRequest }>('/api/runs', {
    schema: {
      body: {
        type: 'object', required: ['sessionId', 'requestId', 'input'], additionalProperties: false,
        properties: {
          sessionId: key,
          requestId: { type: 'string', minLength: 1, maxLength: 128, pattern: '\\S' },
          input: { type: 'string', minLength: 1, maxLength: 100000, pattern: '\\S' },
          model: {
            type: 'object', required: ['provider', 'model'], additionalProperties: false,
            properties: {
              provider: { type: 'string', minLength: 1, maxLength: 128 },
              model: { type: 'string', minLength: 1, maxLength: 256 },
              reasoningEffort: { type: 'string', minLength: 1, maxLength: 32 },
            },
          },
        },
      },
    },
  }, async (request, reply) => {
    try {
      return reply.code(202).send(await runs.submit(request.body))
    } catch (error) {
      if (error instanceof SubmissionConflictError || error instanceof SessionBusyError) {
        return reply.code(409).send({ error: error.message })
      }
      throw error
    }
  })

  server.get<{ Params: { sessionId: string } }>('/api/sessions/:sessionId/runs', {
    schema: { params: { type: 'object', required: ['sessionId'], properties: { sessionId: key } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { runs: await runs.listSessionRuns(request.params.sessionId) }
  })

  server.get<RunParams>('/api/runs/:runId', { schema: { params: runParams } }, async (request, reply) => {
    const run = await runs.getRun(request.params.runId)
    reply.header('Cache-Control', 'no-store')
    return run ?? reply.code(404).send({ error: 'Run not found' })
  })

  server.get<RunEventsRequest>('/api/runs/:runId/events', {
    schema: { params: runParams, querystring: runEventsQuery },
  }, async (request, reply) => {
    const runId = request.params.runId
    const initial = await runs.getRun(runId)
    if (!initial) return reply.code(404).send({ error: 'Run not found' })
    const header = request.headers['last-event-id']
    const rawCursor = request.query.after ?? header
    const resume = rawCursor !== undefined
    // Events are DSH-native and not folded into the snapshot, so a fresh observer replays from the start.
    let cursor = resume ? Number(rawCursor) : 0
    if ((typeof rawCursor === 'string' && !/^\d+$/.test(rawCursor)) || Array.isArray(rawCursor)
      || !Number.isSafeInteger(cursor) || cursor < 0 || cursor > initial.lastEventSeq) {
      return reply.code(400).send({ error: 'Invalid run event cursor' })
    }

    reply.hijack()
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) reply.raw.setHeader(name, value)
    }
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache',
      Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
    })
    let reading = false
    let closed = false
    let timer: NodeJS.Timeout | undefined
    let heartbeat: NodeJS.Timeout | undefined
    const close = () => {
      closed = true
      clearInterval(timer)
      clearInterval(heartbeat)
      streams.delete(close)
      reply.raw.off('close', close)
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end()
    }
    const send = async (event: RunStreamEvent, sequence?: number) => {
      if (reply.raw.destroyed || reply.raw.writableEnded) return close()
      // The snapshot carries no `id:`, so a reconnect resumes from the last event actually received.
      const id = sequence === undefined ? '' : `id: ${sequence}\n`
      const writable = reply.raw.write(`${id}data: ${JSON.stringify(event)}\n\n`)
      if (!writable) await new Promise<void>(resolve => {
        const done = () => {
          clearTimeout(deadline)
          reply.raw.off('drain', done)
          reply.raw.off('close', done)
          resolve()
        }
        const deadline = setTimeout(() => { close(); done() }, 15_000)
        reply.raw.once('drain', done)
        reply.raw.once('close', done)
      })
    }
    streams.add(close)
    reply.raw.on('close', close)
    const poll = async () => {
      if (reading || closed) return
      reading = true
      try {
        // Drain bounded batches before waiting again, including a terminal run's complete backlog.
        while (!closed) {
          const observation = await runs.observe(runId, cursor)
          if (closed) return
          if (!observation) return close()
          for (const event of observation.events) {
            if (closed) return
            if (event.sequence !== cursor + 1) throw new Error('Run event sequence gap')
            await send({ type: 'event', ...event }, event.sequence)
            cursor = event.sequence
          }
          if (cursor >= observation.lastEventSeq) {
            if (isTerminalRun(observation.status)) close()
            return
          }
          if (!observation.events.length) throw new Error('Run event replay is incomplete')
        }
      } catch (error) {
        server.log.error(error, 'Failed to observe run')
        close()
      } finally { reading = false }
    }
    if (!resume) await send({ type: 'snapshot', run: initial })
    if (closed) return
    timer = setInterval(poll, 250)
    heartbeat = setInterval(() => {
      if (!reading && !reply.raw.write(': heartbeat\n\n')) close()
    }, 15_000)
    void poll()
  })

  server.get('/api/health', async () => ({ status: 'ok', service: 'api' }))
}
