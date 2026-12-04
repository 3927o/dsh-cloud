/**
 * End-to-end check without Redis: runs submitted over HTTP, drained from the outbox into the real
 * run handler and runtime, observed over SSE; everything on a throwaway SQLite file.
 *   node scripts/smoke.ts [profileDir]
 */
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { businessModels, outboxStore, RunRepository } from '@dsh-cloud/database'
import { createDatabase, type DatabaseConfig } from '@dsh-cloud/database-client'
import type { RunAccepted, RunSnapshot, RunStreamEvent } from '@dsh-cloud/contracts'
import { AgentRunHandler } from '../apps/agent-worker/run-handler.ts'
import { AgentRuntime } from '../apps/agent-worker/runtime/index.ts'
import { RunService } from '../apps/api/run-service.ts'
import { createServer } from '../apps/api/server.ts'

const profileDir = resolve(process.argv[2] ?? join(import.meta.dirname, '../examples/echo-agent'))
const dir = mkdtempSync(join(tmpdir(), 'dsh-cloud-smoke-'))
const config: DatabaseConfig = { type: 'sqlite', path: join(dir, 'smoke.sqlite') }
const db = await createDatabase(config, businessModels(config))
const runtime = new AgentRuntime({ profileDir, sessionDatabase: config })
const server = await createServer({ runs: new RunService(db), logger: false })
const failures: string[] = []
const check = (ok: boolean, label: string) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failures.push(label) }

/** Parse a whole SSE response; the stream ends when the run is terminal. */
async function observe(base: string, runId: string, lastEventId?: number) {
  const response = await fetch(`${base}/api/runs/${runId}/events`, { headers: lastEventId === undefined ? {} : { 'Last-Event-ID': String(lastEventId) } })
  const text = await response.text()
  return text.split('\n\n').filter(frame => frame.includes('data: ')).map(frame => {
    const id = /^id: (\d+)$/m.exec(frame)?.[1]
    return { id: id === undefined ? undefined : Number(id), data: JSON.parse(/^data: (.*)$/m.exec(frame)![1]) as RunStreamEvent }
  })
}

try {
  await runtime.init()
  const handler = new AgentRunHandler(db, runtime)
  const outbox = outboxStore(db)
  // Stand-in for Redis + QueueWorker: deliver every pending outbox entry to the handler.
  const drain = async () => {
    for (const runId of await outbox.pending()) {
      await handler.execute(runId, new AbortController().signal)
      await outbox.acknowledge(runId)
    }
  }
  const address = await server.listen({ host: '127.0.0.1', port: 0 })
  const post = (body: unknown) => fetch(`${address}/api/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const sessionId = randomUUID()

  for (const [input, model] of [['hello', undefined], ['second turn', { provider: 'echo', model: 'echo-1' }]] as const) {
    const request = { sessionId, requestId: randomUUID(), input, ...(model ? { model } : {}) }
    const submitted = await post(request)
    const accepted = await submitted.json() as RunAccepted
    check(submitted.status === 202 && accepted.accepted, `${input}: accepted (202)`)
    const retried = await (await post(request)).json() as RunAccepted
    check(!retried.accepted && retried.runId === accepted.runId, `${input}: retry returns the same run`)
    check((await post({ ...request, input: 'different' })).status === 409, `${input}: reused requestId with other input → 409`)
    check((await post({ sessionId, requestId: randomUUID(), input: 'x' })).status === 409, `${input}: second run while queued → 409 SESSION_BUSY`)

    const live = observe(address, accepted.runId)
    await new Promise(resolve => setTimeout(resolve, 100))
    await drain()
    const run = await (await fetch(`${address}/api/runs/${accepted.runId}`)).json() as RunSnapshot
    console.log(`\nrun "${input}" → ${run.status}${run.error ? ` (${run.error})` : ''}, ${run.lastEventSeq} events`)
    check(run.status === 'completed', `${input}: completed`)

    const frames = await observe(address, accepted.runId)
    const events = frames.flatMap(frame => frame.data.type === 'event' ? [frame.data] : [])
    check(frames[0]?.data.type === 'snapshot' && frames[0].id === undefined, `${input}: SSE starts with a snapshot without id`)
    check(events.length === run.lastEventSeq && events.every((value, index) => value.sequence === index + 1), `${input}: SSE replays all ${events.length} events in order`)
    check(frames.slice(1).every(frame => frame.data.type === 'event' && frame.id === frame.data.sequence), `${input}: SSE id equals sequence`)
    const types = events.map(value => value.event.type === 'session.event' ? (value.event.data as { type: string }).type : value.event.type)
    console.log('  ' + [...new Set(types)].join(', '))
    const reply = events.flatMap(value => {
      const data = value.event.type === 'session.event' ? value.event.data as { type: string; data: { message: { content: { type: string; text?: string }[] } } } : undefined
      return data?.type === 'assistant/message' ? data.data.message.content.map(block => block.text ?? '') : []
    }).join('')
    check(reply === `echo: ${input}`, `${input}: reply "${reply}"`)
    check(events.at(0)?.event.type === 'run.started' && events.at(-1)?.event.type === 'run.completed', `${input}: run.started … run.completed`)
    check(types.includes('assistant.stream'), `${input}: live stream frames recorded`)
    const liveFrames = await live
    check(JSON.stringify(liveFrames.slice(1)) === JSON.stringify(frames.slice(1)), `${input}: observer attached before execution sees the same stream`)
    const resumed = await observe(address, accepted.runId, run.lastEventSeq - 2)
    check(resumed.length === 2 && resumed[0].id === run.lastEventSeq - 1, `${input}: Last-Event-ID resumes after the cursor`)
  }

  const listed = await (await fetch(`${address}/api/sessions/${sessionId}/runs`)).json() as { runs: RunSnapshot[] }
  check(listed.runs.length === 2 && listed.runs[0].model?.model === 'echo-1', 'session lists its runs, newest first')
  check((await fetch(`${address}/api/runs/${randomUUID()}`)).status === 404, 'unknown run → 404')
  check((await fetch(`${address}/api/runs/${listed.runs[0].id}/events?after=99999`)).status === 400, 'cursor past the end → 400')
  const stored = await runtime.context.get('sessionPersistence')!.stat(sessionId as never)
  check((stored?.eventCount ?? 0) > 0, `session persisted in database (${stored?.eventCount} events)`)

  // Worker-side guard: a run delivered while another run of its session is executing is rejected.
  const busy = randomUUID()
  const blocker = randomUUID()
  await db.transaction(async manager => {
    const runs = new RunRepository(manager)
    await runs.create({ id: blocker, sessionId, requestId: randomUUID(), input: 'x' })
    await runs.start(blocker, 'other-worker')
    await runs.create({ id: busy, sessionId, requestId: randomUUID(), input: 'y' })
  })
  await handler.execute(busy, new AbortController().signal)
  const rejected = await db.read(manager => new RunRepository(manager).find(busy))
  check(rejected?.status === 'failed' && !!rejected.error?.startsWith('SESSION_BUSY'), 'worker rejects a busy session')
} finally {
  await server.close()
  await runtime.dispose()
  await db.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed')
process.exitCode = failures.length ? 1 : 0
