import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError, SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import { openPlatformDatabase } from '@dsh-cloud/database'
import { databaseKey, databaseRecord, SESSION_CREDENTIAL, SecretBox } from '@dsh-cloud/platform'
import { startEchoServer } from '../examples/echo-server.ts'
import { setDefaultModel, setProvider } from '../apps/api/services/models.ts'
import { AgentRuntime } from '../apps/agent-worker/runtime/index.ts'
import { createAgent, createSession } from '../apps/api/services/agents.ts'
import { sessionHistory } from '../apps/api/services/sessions.ts'

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sessions-'))
  const platform = await openPlatformDatabase({ type: 'sqlite', path: join(dir, 'shared.sqlite') }, new SecretBox(randomBytes(32).toString('base64')))
  const { db, credentials } = platform
  const history = sessionHistory(credentials)
  const echo = await startEchoServer()
  const workers: AgentRuntime[] = []
  t.after(async () => {
    for (const worker of workers) await worker.dispose()
    await history.close()
    await echo.close()
    await db.close()
    await rm(dir, { recursive: true, force: true })
  })
  async function worker(name: string) {
    const { id } = await createAgent(platform, name)
    await setProvider(credentials, id, 'echo', echo.provider)
    await setDefaultModel(credentials, id, { provider: 'echo', model: 'echo-1' })
    const runtime = new AgentRuntime({ credentials, profileDir: resolve('examples/echo-agent'), agentId: id, slots: {} })
    workers.push(runtime)
    await runtime.init()
    const { sessionId } = await createSession(db, id)
    const run = () => runtime.execute({ id: randomUUID(), sessionId, input: name }, new AbortController().signal, () => {})
    return { id, runtime, sessionId: SessionId(sessionId), run, persistence: runtime.context.sessionPersistence }
  }
  return { dir, platform, worker, history }
}

test('agents sharing the default database can only list, inspect and open their own sessions', async t => {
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
  await assert.rejects(b.persistence.create(own!.header), SessionPersistenceNotFoundError)
  await assert.rejects(history.events(b.id, a.sessionId, -1), /Session not found/)
  assert.equal((await history.events(a.id, a.sessionId, -1)).length, own!.eventCount)
})

test('API and Worker refresh a session credential together and keep open handles on their original connection', async t => {
  const { worker, history, platform, dir } = await fixture(t)
  const a = await worker('switch')
  assert.equal(await a.run(), 'completed')
  const events = () => history.events(a.id, a.sessionId, -1)
  const before = await events()
  assert.ok(before.length)
  const handle = await a.persistence.open(a.sessionId, 'read')
  try {
    await platform.credentials.modifyRecord(a.id, SESSION_CREDENTIAL, async () => databaseRecord({ type: 'sqlite', path: join(dir, 'next.sqlite') }))
    assert.equal((await events()).length, 0)
    assert.equal(await a.persistence.stat(a.sessionId), undefined)
    assert.equal((await handle.read()).events.length, before.length)
    assert.equal(await a.run(), 'completed')
    assert.equal((await events()).length, (await a.persistence.stat(a.sessionId))!.eventCount)
  } finally { await handle.close() }
})

test('a retired SQLite credential is not an active Profile binding', async t => {
  const { platform, dir } = await fixture(t)
  const { id } = await createAgent(platform, 'archived')
  const { db, credentials } = platform
  await db.transaction(m => credentials.put(m, { owner_id: id, key: databaseKey('orders'), kind: null },
    databaseRecord({ type: 'sqlite', path: join(dir, 'orders.sqlite') })))
  const runtime = new AgentRuntime({ credentials, profileDir: resolve('examples/echo-agent'), agentId: id, slots: { orders: {} } })
  try { await assert.rejects(runtime.init(), /not bound: orders/) }
  finally { await runtime.dispose() }
})

test('Worker shutdown releases the writer before closing an old database target', async t => {
  const { worker, platform, dir } = await fixture(t)
  const a = await worker('shutdown')
  assert.equal(await a.run(), 'completed')
  const writer = await a.persistence.open(a.sessionId, 'write')
  await platform.credentials.modifyRecord(a.id, SESSION_CREDENTIAL, async () => databaseRecord({ type: 'sqlite', path: join(dir, 'new.sqlite') }))
  assert.equal(await a.persistence.stat(a.sessionId), undefined)
  await writer.flush()
  assert.ok((await writer.read()).events.length)
  await a.runtime.dispose()
  assert.deepEqual(await platform.db.query('SELECT session_id FROM session_writers'), [])
})

test('only an expired writer can be replaced', async t => {
  const { worker, platform } = await fixture(t)
  const a = await worker('lease')
  assert.equal(await a.run(), 'completed')
  const open = () => a.persistence.open(a.sessionId, 'write')
  const original = await open()
  await assert.rejects(open(), SessionAlreadyOwnedError)
  await platform.db.query('UPDATE session_writers SET expires_at = 0 WHERE session_id = ?', [a.sessionId])
  const current = await open()
  await original.close()
  await current.flush()
  await current.close()
})
