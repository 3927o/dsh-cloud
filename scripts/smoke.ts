/**
 * End-to-end check without Redis: runs submitted over HTTP, drained from the outbox into the real
 * run handler and runtime, observed over SSE; everything on a throwaway SQLite file.
 *   node scripts/smoke.ts [profileDir]
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { businessModels, outboxStore, RunRepository } from '@dsh-cloud/database'
import { createDatabase, type DatabaseConfig } from '@dsh-cloud/database-client'
import { PlatformStore, SecretBox } from '@dsh-cloud/platform'
import { BASE_VERSION } from '@dsh-cloud/platform/profiles'
import { sessionModels } from '@dsh-cloud/database/session'
import { VersionService } from '../apps/api/version-service.ts'
import type { RunAccepted, RunSnapshot, RunStreamEvent } from '@dsh-cloud/contracts'
import { AgentRunHandler } from '../apps/agent-worker/run-handler.ts'
import { AgentRuntime } from '../apps/agent-worker/runtime/index.ts'
import { RunService } from '../apps/api/run-service.ts'
import { createServer } from '../apps/api/server.ts'

const profileDir = resolve(process.argv[2] ?? join(import.meta.dirname, '../examples/echo-agent'))
const dir = mkdtempSync(join(tmpdir(), 'dsh-cloud-smoke-'))
const config: DatabaseConfig = { type: 'sqlite', path: join(dir, 'smoke.sqlite') }
const db = await createDatabase(config, businessModels(config))
const store = new PlatformStore(db, new SecretBox(randomBytes(32).toString('base64')))
const agent = await store.createAgent('echo')
const version = await store.createVersion(agent.id, profileDir, BASE_VERSION)
await store.updateVersion(version.id, { status: 'ready' })
await store.activate(agent.id, version.id)
const { key } = await store.issueKey(agent.id)
const headers = { authorization: `Bearer ${key}` }
const runtime = new AgentRuntime({ profileDir, sessionDatabase: config, store, agentId: agent.id, slots: {} })
const sessionDb = await createDatabase(config, sessionModels(config))
const server = await createServer({ runs: new RunService(store, async () => {}), store, sessionDb, versions: new VersionService(store, join(dir, 'profiles')), adminKey: 'smoke-admin', logger: false })
const failures: string[] = []
const check = (ok: boolean, label: string) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failures.push(label) }

/** Parse a whole SSE response; the stream ends when the run is terminal. */
async function observe(base: string, runId: string, lastEventId?: number) {
  const response = await fetch(`${base}/v1/runs/${runId}/events`, { headers: { ...headers, ...(lastEventId === undefined ? {} : { 'Last-Event-ID': String(lastEventId) }) } })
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
  const { sessionId } = await (await fetch(`${address}/v1/sessions`, { method: 'POST', headers })).json() as { sessionId: string }
  const post = (body: unknown) => fetch(`${address}/v1/sessions/${sessionId}/runs`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  let lastRunId = ''

  for (const input of ['hello', 'second turn']) {
    const request = { requestId: randomUUID(), input }
    const submitted = await post(request)
    const accepted = await submitted.json() as RunAccepted
    check(submitted.status === 202 && !!accepted.runId, `${input}: accepted (202)`)
    const retried = await (await post(request)).json() as RunAccepted
    check(retried.runId === accepted.runId, `${input}: retry returns the same run`)
    check((await post({ ...request, input: 'different' })).status === 409, `${input}: reused requestId with other input → 409`)
    check((await post({ requestId: randomUUID(), input: 'x' })).status === 409, `${input}: second run while queued → 409 SESSION_BUSY`)

    const live = observe(address, accepted.runId)
    await new Promise(resolve => setTimeout(resolve, 100))
    await drain()
    const run = await (await fetch(`${address}/v1/runs/${accepted.runId}`, { headers })).json() as RunSnapshot
    console.log(`\nrun "${input}" → ${run.status}${run.error ? ` (${run.error})` : ''}, ${run.lastEventSeq} events`)
    check(run.status === 'completed', `${input}: completed`)

    const frames = await observe(address, accepted.runId)
    lastRunId = accepted.runId
    const events = frames.map(frame => frame.data)
    check(frames[0]?.data.type === 'run.started' && frames[0].id === 1, `${input}: SSE starts with the first persisted event`)
    check(events.length === run.lastEventSeq && events.every((value, index) => value.seq === index + 1), `${input}: SSE replays all ${events.length} events in order`)
    check(frames.every(frame => frame.id === frame.data.seq), `${input}: SSE id equals sequence`)
    const types = events.map(value => value.type === 'session.event' ? (value.data as { type: string }).type : value.type)
    console.log('  ' + [...new Set(types)].join(', '))
    const reply = events.flatMap(value => {
      const data = value.type === 'session.event' ? value.data as { type: string; data: { message: { content: { type: string; text?: string }[] } } } : undefined
      return data?.type === 'assistant/message' ? data.data.message.content.map(block => block.text ?? '') : []
    }).join('')
    check(reply === `echo: ${input}`, `${input}: reply "${reply}"`)
    check(events.at(0)?.type === 'run.started' && events.at(-1)?.type === 'run.completed', `${input}: run.started … run.completed`)
    check(types.includes('assistant.stream'), `${input}: live stream frames recorded`)
    const liveFrames = await live
    check(JSON.stringify(liveFrames) === JSON.stringify(frames), `${input}: observer attached before execution sees the same stream`)
    const resumed = await observe(address, accepted.runId, run.lastEventSeq - 2)
    check(resumed.length === 2 && resumed[0].id === run.lastEventSeq - 1, `${input}: Last-Event-ID resumes after the cursor`)
  }

  const history = await (await fetch(`${address}/v1/sessions/${sessionId}/events`, { headers })).json() as { events: { type: string }[] }
  check(history.events.filter(event => event.type === 'user/message').length === 2, 'session history contains both turns')
  check((await fetch(`${address}/v1/runs/${randomUUID()}`, { headers })).status === 404, 'unknown run → 404')
  check((await fetch(`${address}/v1/runs/${lastRunId}/events?after=99999`, { headers })).status === 400, 'cursor past the end → 400')
  const stored = await runtime.context.get('sessionPersistence')!.stat(sessionId as never)
  check((stored?.eventCount ?? 0) > 0, `session persisted in database (${stored?.eventCount} events)`)

  // v2 claims active_session at submission, so duplicate active runs fail at the database boundary.
  const blocker = randomUUID()
  await db.transaction(async manager => {
    const runs = new RunRepository(manager)
    await runs.create({ id: blocker, agentId: agent.id, agentVersionId: version.id, sessionId, input: 'x' })
    await runs.start(blocker, 'other-worker')
  })
  let busyRejected = false
  try {
    await db.transaction(manager => new RunRepository(manager).create({ id: randomUUID(), agentId: agent.id, agentVersionId: version.id, sessionId, input: 'y' }))
  } catch { busyRejected = true }
  check(busyRejected, 'database rejects a second active run of the same session')
} finally {
  await server.close()
  await runtime.dispose()
  await sessionDb.close()
  await db.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed')
process.exitCode = failures.length ? 1 : 0
