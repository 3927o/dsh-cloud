import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { bindTestSessions, startTestPostgres, testWorkspace } from './smoke.ts'
import { Context } from '@deepseek-ai/cordis'
import { credentialKey, credentialRef } from '@deepseek-ai/dsh-credentials'
import { openPlatformDatabase, VersionEntity } from '@dsh-cloud/platform-database'
import { runtimeDriver } from '@dsh-cloud/runtime-driver'
import { databaseKey, databaseSlot, SESSION_CREDENTIAL, SecretBox } from '@dsh-cloud/platform'
import { RuntimeCredentials } from '../apps/agent-worker/credentials.ts'
import { AgentRuntime } from '../apps/agent-runtime/runtime/index.ts'
import PlatformCredentials from '../apps/agent-runtime/plugins/credentials.ts'
import { createAgent } from '../apps/api/services/agents.ts'
import { listCredentials, setCredential } from '../apps/api/services/credentials.ts'
import { bindDatabase, createDatabase, listDatabases } from '../apps/api/services/workspace-databases.ts'
import { VersionService } from '../apps/api/services/versions.ts'

const postgres = startTestPostgres()
after(postgres.close)

const business = { type: 'postgres' as const, url: 'postgres://user:pass@localhost/business' }
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-credentials-'))
  const platform = await openPlatformDatabase(postgres.database(), new SecretBox(randomBytes(32).toString('base64')))
  t.after(async () => {
    await platform.db.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { ...platform, ...await testWorkspace(platform.db), dir, runtime: new RuntimeCredentials(platform.credentials) }
}

test('one database plugin maps arbitrary names to Agent credentials and enforces readonly', async t => {
  const platform = await fixture(t)
  const { db, runtime, workspaceId } = platform
  const { id } = await createAgent(db, workspaceId, 'orders')
  const orders = postgres.database()
  const { id: databaseId } = await createDatabase(platform, workspaceId, { name: 'orders', ...orders })
  await bindDatabase(platform, workspaceId, id, { slot: 'sessions' }, { databaseId })
  for (const name of ['orders', 'reports']) await bindDatabase(platform, workspaceId, id, { slot: name }, { databaseId, readonly: true })
  const agent = new AgentRuntime({ profileDir: resolve('examples/echo-agent'), credentials: runtime.forAgent(id) })
  await agent.init()
  const ctx = agent.context
  const writer = ctx.databases.get('sessions')
  try {
    assert.deepEqual(await writer.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'"), [])
    await writer.query('CREATE TABLE orders (id INTEGER)')
    await writer.transaction(tx => tx.query('INSERT INTO orders VALUES ($1)', [1]))
    for (const name of ['orders', 'reports']) {
      const slot = ctx.databases.get(name)
      const connection = await slot.acquire()
      assert.equal(connection.readonly, true)
      connection.release()
      assert.deepEqual(await slot.read(tx => tx.query('SELECT id FROM orders')), [{ id: 1 }])
      await assert.rejects(slot.query('DELETE FROM orders'), /read-only/)
      await assert.rejects(slot.transaction(async () => {}), /read-only/)
    }
  } finally { await agent.dispose() }
  await assert.rejects(writer.query('SELECT 1'), /closing/)
})

test('independent Agent keys and serialized plugin changes across clients', async t => {
  const { db, credentials, runtime, workspaceId } = await fixture(t)
  const a = await createAgent(db, workspaceId, 'a')
  const b = await createAgent(db, workspaceId, 'b')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  new PlatformCredentials(ctx, runtime.forAgent(a.id))
  const second = runtime.forAgent(a.id)
  const provider = ctx.credentials
  const ref = credentialRef('TOKEN')
  const key = credentialKey('example', 'token')
  assert.deepEqual(await provider.describeRecord(SESSION_CREDENTIAL), { configured: false, writable: false, kind: undefined })
  await assert.rejects(provider.deleteRecord(SESSION_CREDENTIAL), /admin API/)
  await setCredential(credentials, a.id, ref, 'secret-1234')
  await setCredential(credentials, b.id, ref, 'other')
  assert.equal((await provider.resolve(ref))?.value, 'secret-1234')
  assert.equal((await listCredentials(credentials, a.id))[0].preview, '••••1234')
  await setCredential(credentials, a.id, ref)
  assert.equal(await provider.resolve(ref), undefined)
  assert.equal(await credentials.get(b.id, ref), 'other')
  await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? second : provider).modifyRecord(key,
    async current => ({ kind: 'grant', payload: current?.kind === 'grant' ? Number(current.payload) + 1 : 1 }))))
  const result = await provider.modifyRecord(key, async () => undefined)
  assert.deepEqual(result, { kind: 'grant', payload: 8 })
  assert.equal(await credentials.get(b.id, key), undefined)
  await assert.rejects(provider.modifyRecord(key, async () => { throw new Error('aborted') }), /aborted/)
  assert.deepEqual(await provider.readRecord(key), result)
  await provider.modifyRecord(key, async () => ({ kind: 'api-key', key: 'new' }))
  assert.deepEqual(await provider.describeRecord(key), { configured: true, writable: true, kind: 'api-key' })
  await provider.deleteRecord(key)
  assert.equal(await provider.readRecord(key), undefined)
})

test('database keys round-trip, activation needs a session database and business settings are independent', async t => {
  const platform = await fixture(t)
  const { dir, db, credentials, workspaceId } = platform
  for (const slot of ['order_items', 'order-uitems', 'order-_--_u', 'a' + '_'.repeat(63)]) {
    assert.equal(databaseSlot(databaseKey(slot)), slot)
  }
  const { id } = await createAgent(db, workspaceId, 'orders')
  const versions = new VersionService(db, dir, runtimeDriver())
  const slot = 'order_items'
  await db.transaction(m => m.getRepository(VersionEntity).insert({ id: 'v', agent_id: id, status: 'ready',
    base_version: 'test', artifact_path: '', created_at: 1 }))
  await assert.rejects(versions.activate(id, 'v'), /会话库/)
  await bindTestSessions(platform, workspaceId, id, postgres.database())
  await versions.activate(id, 'v')
  const { id: databaseId } = await createDatabase(platform, workspaceId, { name: 'business', ...business })
  await bindDatabase(platform, workspaceId, id, { slot }, { databaseId, readonly: true })
  assert.equal((await listDatabases(credentials, id))[0].readonly, true)
  await bindDatabase(platform, workspaceId, id, { slot }, { databaseId, poolSize: 3, readonly: false })
  const [binding] = await listDatabases(credentials, id)
  assert.equal(binding.slot, slot)
  assert.equal(binding.poolSize, 3)
  assert.equal(binding.readonly, false)
  assert.equal(binding.target, 'localhost/business')
  await bindDatabase(platform, workspaceId, id, { slot })
  assert.deepEqual(await listDatabases(credentials, id), [])
})
