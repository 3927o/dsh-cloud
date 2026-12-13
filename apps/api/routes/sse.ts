import type { FastifyInstance, FastifyReply } from 'fastify'
import { isTerminalRun } from '@dsh-cloud/contracts'
import type { RunService } from '../services/runs.ts'

export async function streamRun(server: FastifyInstance, reply: FastifyReply, runs: RunService, runId: string, after: number, streams: Set<() => void>) {
  reply.hijack()
  for (const [name, value] of Object.entries(reply.getHeaders())) if (value !== undefined) reply.raw.setHeader(name, value)
  reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
  let cursor = after
  let reading = false
  let closed = false
  let timer: NodeJS.Timeout
  let heartbeat: NodeJS.Timeout
  const close = () => {
    closed = true; clearInterval(timer); clearInterval(heartbeat); streams.delete(close)
    reply.raw.off('close', close)
    if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end()
  }
  streams.add(close)
  reply.raw.on('close', close)
  const poll = async () => {
    if (reading || closed) return
    reading = true
    try {
      while (!closed) {
        const observation = await runs.observe(runId, cursor)
        if (!observation) return close()
        for (const event of observation.events) {
          if (closed) return
          if (event.seq !== cursor + 1) throw new Error('Run event sequence gap')
          if (!reply.raw.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)) {
            await new Promise<void>(resolve => {
              const done = () => { clearTimeout(deadline); reply.raw.off('drain', done); reply.raw.off('close', done); resolve() }
              const deadline = setTimeout(() => { close(); done() }, 15_000)
              reply.raw.once('drain', done); reply.raw.once('close', done)
            })
          }
          cursor = event.seq
        }
        if (cursor >= observation.lastEventSeq) { if (isTerminalRun(observation.status)) close(); return }
        if (!observation.events.length) throw new Error('Run event replay is incomplete')
      }
    } catch (error) { server.log.error(error, 'SSE failed'); close() }
    finally { reading = false }
  }
  timer = setInterval(() => void poll(), 250)
  heartbeat = setInterval(() => { if (!reading && !reply.raw.write(': heartbeat\n\n')) close() }, 15_000)
  await poll()
}
