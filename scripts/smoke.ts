/**
 * End-to-end check without Redis: runs submitted over HTTP, drained from the outbox into the real
 * run handler and runtime, observed over SSE; separate temporary platform and session databases.
 *   node scripts/smoke.ts [profileDir]
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { credentialRef, credentialKey } from '@deepseek-ai/dsh-credentials'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import { openPlatformDatabase, outboxStore, RunRepository, VersionEntity } from '@dsh-cloud/database'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
import { databaseRecord, SESSION_CREDENTIAL, SecretBox } from '@dsh-cloud/platform'
import { BASE_VERSION } from '@dsh-cloud/platform/profiles'
import { VersionService } from '../apps/api/services/versions.ts'
import type { RunAccepted, RunSnapshot, RunStreamEvent } from '@dsh-cloud/contracts'
import { AgentRunHandler } from '../apps/agent-worker/run-handler.ts'
import { startEchoServer } from '../examples/echo-server.ts'
import { setDefaultModel, setProvider } from '../apps/api/services/models.ts'
import { AgentRuntime } from '../apps/agent-worker/runtime/index.ts'
import { ApiKeyService } from '../apps/api/services/api-keys.ts'
import { createAgent, createSession } from '../apps/api/services/agents.ts'
import { setCredential } from '../apps/api/services/credentials.ts'
import { RunService } from '../apps/api/services/runs.ts'
import { createServer } from '../apps/api/server.ts'

/** One disposable local instance per process, a fresh database per fixture. Never read deployment settings. */
export function startTestPostgres() {
  const password = randomBytes(24).toString('hex')
  const docker = (...args: string[]) => execFileSync('docker', args, {
    encoding: 'utf8', env: { ...process.env, POSTGRES_PASSWORD: password }, timeout: 30_000,
  }).trim()
  const id = docker('run', '--rm', '-d', '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD', 'postgres:17-alpine')
  const close = () => { docker('rm', '-f', id) }
  try {
    docker('exec', id, 'sh', '-c', 'until pg_isready -q -h 127.0.0.1 -U postgres; do sleep 0.1; done')
    const address = docker('port', id, '5432/tcp')
    return {
      close,
      database(): DatabaseConfig {
        const name = 'test_' + randomUUID().replaceAll('-', '')
        docker('exec', id, 'createdb', '-U', 'postgres', name)
        return { type: 'postgres', url: `postgres://postgres:${password}@${address}/${name}` }
      },
    }
  } catch (error) { close(); throw error }
}

if (import.meta.main) {
  const postgres = startTestPostgres()
  try { await smoke(postgres) } finally { postgres.close() }
}

async function smoke(postgres: ReturnType<typeof startTestPostgres>) {
  const profileDir = resolve(process.argv[2] ?? join(import.meta.dirname, '../examples/echo-agent'))
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cloud-smoke-'))
  const config = postgres.database()
  const secrets = new SecretBox(randomBytes(32).toString('base64'))
  const platform = await openPlatformDatabase(config, secrets)
  const { db, credentials } = platform
  const agent = await createAgent(platform, 'echo')
  const echo = await startEchoServer()
  async function configureEcho(id: string) {
    await setProvider(credentials, id, 'echo', echo.provider)
    await setDefaultModel(credentials, id, { provider: 'echo', model: 'echo-1' })
  }
  await configureEcho(agent.id)
  const versions = new VersionService(db, join(dir, 'profiles'))
  const version = { id: randomUUID(), agent_id: agent.id, artifact_path: profileDir, base_version: BASE_VERSION,
    status: 'ready' as const, databases: '{}', created_at: Date.now() }
  await db.transaction(m => m.getRepository(VersionEntity).insert(version))
  await versions.activate(agent.id, version.id)
  const apiKeys = new ApiKeyService(db, secrets)
  const { key } = await apiKeys.issue(agent.id)
  const headers = { authorization: `Bearer ${key}` }
  const sessionDatabase = postgres.database()
  await db.transaction(m => credentials.put(m, { owner_id: agent.id, key: SESSION_CREDENTIAL, kind: 'session-database' }, databaseRecord(sessionDatabase)))
  const runtime = new AgentRuntime({ profileDir, credentials, agentId: agent.id, slots: {} })
  const server = await createServer({ ...platform, apiKeys, versions, runs: new RunService(db, async () => {}), adminKey: 'smoke-admin', logger: false })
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
    const preflight = new AgentRuntime({ profileDir, slots: { sessions: {} }, preflight: true })
    try {
      await preflight.init()
      const slot = preflight.context.databases.get('sessions')
      await assert.rejects(slot.query('SELECT 1'), /预检期间不能访问业务数据库/)
      await assert.rejects(slot.acquire(), /预检期间不能访问业务数据库/)
      check((await preflight.context.sessionPersistence.list()).length === 0, 'preflight keeps the sessions business slot separate from temporary persistence')
    } finally { await preflight.dispose() }

    await runtime.init()
    assert.throws(() => runtime.context.databases.get('sessions'), /not declared/)
    const provider = runtime.context.credentials
    assert.deepEqual(await provider.readRecord(SESSION_CREDENTIAL), databaseRecord(sessionDatabase))
    check(!await provider.resolve(credentialRef('sessions')), 'session database is separate from string credentials')
    await setCredential(credentials, agent.id, 'sessions', 'profile-secret')
    check((await provider.resolve(credentialRef('sessions')))?.value === 'profile-secret', 'same-name Profile secret is independent')
    const grant = credentialKey('example', 'default')
    await provider.modifyRecord(grant, async () => ({ kind: 'grant', payload: { token: 'example' } }))
    assert.deepEqual(await provider.readRecord(grant), { kind: 'grant', payload: { token: 'example' } })
    await provider.deleteRecord(grant)
    assert.equal(await provider.readRecord(grant), undefined)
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
    const response = await fetch(address + '/admin/agents', { method: 'POST',
      headers: { authorization: 'Bearer smoke-admin', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'other' }) })
    assert.equal(response.status, 200)
    const other = await response.json() as { id: string }
    assert.deepEqual(await credentials.get(other.id, SESSION_CREDENTIAL), databaseRecord(config))
    const foreign = await createSession(db, other.id)
    check((await fetch(`${address}/v1/sessions/${foreign.sessionId}/events`, { headers })).status === 404, 'API rejects another Agent’s session')
    await assert.rejects(runtime.execute({ id: randomUUID(), sessionId: foreign.sessionId, input: 'x' }, new AbortController().signal, () => {}), SessionPersistenceNotFoundError)
    const { sessionId } = await (await fetch(`${address}/v1/sessions`, { method: 'POST', headers })).json() as { sessionId: string }
    const post = (body: unknown) => fetch(`${address}/v1/sessions/${sessionId}/runs`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    let lastRunId = ''

    for (const input of ['hello', 'second turn']) {
      if (lastRunId) {
        await runtime.dispose()
        await runtime.init()
        check(!!await runtime.context.sessionPersistence.stat(SessionId(sessionId)), 'restarted Worker finds the previous turn')
      }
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
    const stored = await runtime.context.sessionPersistence.stat(SessionId(sessionId))
    check(stored?.eventCount === history.events.length, `API and Worker see the same ${stored?.eventCount} events`)

    await configureEcho(other.id)
    const otherRuntime = new AgentRuntime({ profileDir, credentials, agentId: other.id, slots: {} })
    try {
      await otherRuntime.init()
      assert.equal(await otherRuntime.execute({ id: randomUUID(), sessionId: foreign.sessionId, input: 'other' },
        new AbortController().signal, () => {}), 'completed')
      const { key } = await apiKeys.issue(other.id)
      const response = await fetch(`${address}/v1/sessions/${foreign.sessionId}/events`, { headers: { authorization: 'Bearer ' + key } })
      const otherHistory = await response.json() as { events: { type: string }[] }
      check(otherHistory.events.filter(event => event.type === 'user/message').length === 1
        && !await runtime.context.sessionPersistence.stat(SessionId(foreign.sessionId))
        && !await otherRuntime.context.sessionPersistence.stat(SessionId(sessionId)),
      'API and Worker select the correct database for each Agent')
    } finally { await otherRuntime.dispose() }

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
    await echo.close()
    await runtime.dispose()
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
  console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed')
  process.exitCode = failures.length ? 1 : 0
}
