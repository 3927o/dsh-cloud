import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { startTestPostgres, testWorkspace } from './smoke.ts'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError, SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import { openPlatformDatabase } from '@dsh-cloud/platform-database'
import { SecretBox } from '@dsh-cloud/platform'
import { startEchoServer } from '../examples/echo-server.ts'
import { setDefaultModel, setModelGrant, setProvider } from '../apps/api/services/workspace-models.ts'
import { platformDrivers } from '@dsh-cloud/database/drivers'
import { AgentRuntime } from '../apps/agent-runtime/runtime/index.ts'
import { RuntimeCredentials } from '../apps/agent-worker/credentials.ts'
import { setSessionDatabase } from '../apps/api/services/session-database.ts'
import { createAgent, createSession } from '../apps/api/services/agents.ts'
import { sessionHistory } from '../apps/api/services/sessions.ts'

const postgres = startTestPostgres()
after(postgres.close)

async function fixture(t: TestContext) {
  const platform = await openPlatformDatabase(postgres.database(), new SecretBox(randomBytes(32).toString('base64')))
  const { db, credentials } = platform
  const { workspaceId } = await testWorkspace(db)
  const history = sessionHistory(credentials)
  const access = new RuntimeCredentials(credentials)
  const echo = await startEchoServer()
  const workers: AgentRuntime[] = []
  t.after(async () => {
    for (const worker of workers) await worker.dispose()
    await history.close()
    await echo.close()
    await db.close()
  })
  await setProvider(platform, workspaceId, 'echo', echo.provider)
  async function worker(name: string) {
    const { id } = await createAgent(db, workspaceId, name)
    const config = postgres.database()
    await setSessionDatabase(credentials, id, { config })
    const sessions = await platformDrivers.open(config)
    t.after(() => sessions.close())
    await setModelGrant(platform, id, 'echo', ['echo-1'])
    await setDefaultModel(credentials, id, { provider: 'echo', model: 'echo-1' })
    const runtime = new AgentRuntime({ credentials: access.forAgent(id), profileDir: resolve('examples/echo-agent') })
    workers.push(runtime)
    await runtime.init()
    const { sessionId } = await createSession(db, id)
    const run = () => runtime.execute({ id: randomUUID(), sessionId, input: name }, new AbortController().signal, () => {})
    return { id, runtime, sessions, sessionId: SessionId(sessionId), run, persistence: runtime.context.sessionPersistence }
  }
  return { platform, worker, history }
}

test('agents using independent databases can only list, inspect and open their own sessions', async t => {
  const { worker, history } = await fixture(t)
  const a = await worker('first')
  const b = await worker('second')
  assert.equal(await a.run(), 'completed')
  assert.equal(await b.run(), 'completed')
  assert.deepEqual((await b.persistence.list()).map(s => s.header.id), [b.sessionId])
  assert.equal(await b.persistence.stat(a.sessionId), undefined)
  for (const mode of ['read', 'write'] as const) {
    await assert.rejects(b.persistence.open(a.sessionId, mode), SessionPersistenceNotFoundError)
  }
  const own = await a.persistence.stat(a.sessionId)
  await assert.rejects(history.events(b.id, a.sessionId, -1), /Session not found/)
  assert.equal((await history.events(a.id, a.sessionId, -1)).length, own!.eventCount)
})

test('API and Runtime refresh a session credential together and keep open handles on their original connection', async t => {
  const { worker, history, platform } = await fixture(t)
  const a = await worker('switch')
  assert.equal(await a.run(), 'completed')
  const events = () => history.events(a.id, a.sessionId, -1)
  const before = await events()
  assert.ok(before.length)
  const handle = await a.persistence.open(a.sessionId, 'read')
  try {
    const next = postgres.database()
    await setSessionDatabase(platform.credentials, a.id, { config: next })
    assert.equal((await events()).length, 0)
    assert.equal(await a.persistence.stat(a.sessionId), undefined)
    assert.equal((await handle.read()).events.length, before.length)
    assert.equal(await a.run(), 'completed')
    assert.equal((await events()).length, (await a.persistence.stat(a.sessionId))!.eventCount)
  } finally { await handle.close() }
})

test('an unconfigured business database is rejected when accessed', async t => {
  const { worker } = await fixture(t)
  const { runtime } = await worker('missing')
  await assert.rejects(runtime.context.databases.get('orders').query('SELECT 1'), /未配置业务数据库：orders/)
})

test('Runtime shutdown releases the writer before closing an old database target', async t => {
  const { worker, platform } = await fixture(t)
  const a = await worker('shutdown')
  assert.equal(await a.run(), 'completed')
  const writer = await a.persistence.open(a.sessionId, 'write')
  const next = postgres.database()
  await setSessionDatabase(platform.credentials, a.id, { config: next })
  assert.equal(await a.persistence.stat(a.sessionId), undefined)
  await writer.flush()
  assert.ok((await writer.read()).events.length)
  await a.runtime.dispose()
  assert.deepEqual(await a.sessions.query('SELECT session_id FROM session_writers'), [])
})

test('only an expired writer can be replaced', async t => {
  const { worker } = await fixture(t)
  const a = await worker('lease')
  assert.equal(await a.run(), 'completed')
  const open = () => a.persistence.open(a.sessionId, 'write')
  const original = await open()
  await assert.rejects(open(), SessionAlreadyOwnedError)
  await a.sessions.query('UPDATE session_writers SET expires_at = 0 WHERE session_id = $1', [a.sessionId])
  const current = await open()
  await original.close()
  await current.flush()
  await current.close()
})
