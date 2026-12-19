import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { startTestPostgres } from './smoke.ts'
import { Context } from '@deepseek-ai/cordis'
import { credentialKey, credentialRef } from '@deepseek-ai/dsh-credentials'
import { CredentialEntity, openPlatformDatabase, VersionEntity } from '@dsh-cloud/database'
import { builtInDrivers, platformDrivers } from '@dsh-cloud/database/drivers'
import { databaseKey, databaseRecord, databaseSlot, resolveModelRef, SESSION_CREDENTIAL, SecretBox } from '@dsh-cloud/platform'
import PlatformCredentials from '../apps/agent-worker/plugins/credentials.ts'
import { registerDatabaseDrivers } from '../apps/agent-worker/plugins/database-drivers.ts'
import { createDatabasesPlugin } from '../apps/agent-worker/plugins/databases.ts'
import { createAgent } from '../apps/api/services/agents.ts'
import { listCredentials, setCredential } from '../apps/api/services/credentials.ts'
import { editDatabase, listDatabases, setDatabase } from '../apps/api/services/databases.ts'
import { VersionService } from '../apps/api/services/versions.ts'

const postgres = startTestPostgres()
after(postgres.close)

const business = { type: 'postgres' as const, url: 'postgres://user:pass@localhost/business' }
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-credentials-'))
  const config = postgres.database()
  const secrets = new SecretBox(randomBytes(32).toString('base64'))
  const clients: { close(): Promise<void> }[] = []
  const open = async () => {
    const platform = await openPlatformDatabase(config, secrets)
    clients.push(platform.db)
    return platform
  }
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()))
    await rm(dir, { recursive: true, force: true })
  })
  const openLegacy = async () => {
    const db = await platformDrivers.open(config)
    clients.push(db)
    return db
  }
  return { config, secrets, open, openLegacy, dir }
}

for (const version of [3, 4]) test(`v${version} migrates secrets, bindings and plugin records into one encrypted table`, async t => {
  const { config, secrets, open, openLegacy } = await fixture(t)
  const legacy = await openLegacy()
  const session = version === 3 ? config : postgres.database()
  const token = secrets.encrypt('profile-secret')
  const record = { kind: 'api-key', key: 'key' }
  await legacy.query(`
    CREATE TABLE dsh_cloud_schema_versions (name TEXT PRIMARY KEY, version INTEGER);
    INSERT INTO dsh_cloud_schema_versions VALUES ('business', ${version});
    CREATE TABLE agents (id TEXT PRIMARY KEY);
    INSERT INTO agents VALUES ('one');
    CREATE TABLE agent_credential_records (agent_id TEXT, key TEXT, kind TEXT, ciphertext TEXT, revision INTEGER);
  `)
  await legacy.query("INSERT INTO agent_credential_records VALUES ('one', 'example/auth', 'api-key', $1, 1)", [secrets.encrypt(record)])
  if (version === 3) {
    await legacy.query(`
      CREATE TABLE agent_credentials (agent_id TEXT, ref TEXT, ciphertext TEXT, updated_at INTEGER);
      CREATE TABLE agent_databases (agent_id TEXT, slot TEXT, ciphertext TEXT, readonly INTEGER, updated_at INTEGER);
    `)
    await legacy.query("INSERT INTO agent_credentials VALUES ('one', 'sessions', $1, 1)", [token])
    await legacy.query("INSERT INTO agent_databases VALUES ('one', 'sessions', $1, 1, 2)", [secrets.encrypt(business)])
  } else {
    await legacy.query('CREATE TABLE credentials (owner_id TEXT, kind TEXT, ref TEXT, ciphertext TEXT, readonly BOOLEAN, updated_at INTEGER, PRIMARY KEY(owner_id, kind, ref))')
    const insert = "INSERT INTO credentials VALUES ($1, $2, 'sessions', $3, $4, 1)"
    await legacy.query(insert, ['one', 'secret', token, false])
    await legacy.query(insert, ['one', 'database', secrets.encrypt(business), true])
    await legacy.query(insert, ['platform', 'session-database', secrets.encrypt(session), false])
  }
  await legacy.close()

  const { db, credentials } = await open()
  const rows = await db.read(m => m.getRepository(CredentialEntity).find())
  assert.equal(rows.length, 4)
  assert.equal(rows.find(r => r.kind === 'secret')?.ciphertext, token)
  assert.equal(rows.find(r => r.kind === 'database')?.record_kind, 'grant')
  assert.equal(rows.find(r => r.record_kind === 'api-key')?.kind, null)
  assert.equal(await credentials.get('one', 'sessions'), 'profile-secret')
  assert.deepEqual(await credentials.get('one', databaseKey('sessions')), databaseRecord(business, true))
  assert.deepEqual(await credentials.get('one', 'example/auth'), record)
  assert.deepEqual(await db.read(m => m.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('agent_credentials','agent_databases','agent_credential_records','credentials_v4')")), [])
  await db.close()
  const reopened = await open()
  assert.deepEqual(await reopened.credentials.get('one', SESSION_CREDENTIAL), databaseRecord(session))
})

test('v5 copies the old target to existing agents once, new agents get the platform config', async t => {
  const { open, config } = await fixture(t)
  const old = await open()
  const a = await createAgent(old, 'a')
  const b = await createAgent(old, 'b')
  const shared = databaseRecord(postgres.database())
  await old.db.transaction(async m => {
    await m.getRepository(CredentialEntity).delete({ kind: 'session-database' })
    await old.credentials.put(m, { owner_id: 'platform', key: 'platform/sessions', kind: 'session-database' }, shared)
    await m.query("UPDATE dsh_cloud_schema_versions SET version = 5 WHERE name = 'business'")
  })
  await old.db.close()

  const platform = await open()
  const { db, credentials } = platform
  assert.equal(SESSION_CREDENTIAL, 'database/sessions')
  assert.equal(await credentials.get('platform', 'platform/sessions'), undefined)
  assert.deepEqual(await credentials.get(a.id, SESSION_CREDENTIAL), shared)
  assert.deepEqual(await credentials.get(b.id, SESSION_CREDENTIAL), shared)
  const next = await createAgent(platform, 'new')
  assert.deepEqual(await credentials.get(next.id, SESSION_CREDENTIAL), databaseRecord(config))
  const custom = databaseRecord(postgres.database())
  await credentials.modifyRecord(a.id, SESSION_CREDENTIAL, async () => custom)
  await db.close()
  const reopened = await open()
  assert.deepEqual(await reopened.credentials.get(a.id, SESSION_CREDENTIAL), custom)
  assert.deepEqual(await reopened.credentials.get(b.id, SESSION_CREDENTIAL), shared)
})

test('one database plugin maps arbitrary names to credentials and enforces both readonly flags', async t => {
  const { open } = await fixture(t)
  const platform = await open()
  const agent = await createAgent(platform, 'slots')
  const { credentials } = platform
  const ctx = new Context()
  await ctx.plugin(PlatformCredentials, { credentials, resolveModel: resolveModelRef, agentId: agent.id })
  const orders = postgres.database()
  const writer = credentialKey('example', 'writer')
  const reader = credentialKey('example', 'reader')
  await ctx.credentials.modifyRecord(writer, async () => databaseRecord(orders))
  await ctx.credentials.modifyRecord(reader, async () => databaseRecord(orders, true))
  const drivers = await registerDatabaseDrivers(ctx, builtInDrivers)
  await ctx.plugin(createDatabasesPlugin(drivers, {
    sessions: { credential: writer }, reports: { credential: writer, readonly: true }, orders: { credential: reader },
  }))
  const db = ctx.databases.get('sessions')
  try {
    assert.deepEqual(await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'"), [])
    await db.query('CREATE TABLE orders (id INTEGER)')
    await db.transaction(tx => tx.query('INSERT INTO orders VALUES ($1)', [1]))
    for (const name of ['orders', 'reports']) {
      const slot = ctx.databases.get(name)
      assert.equal(slot.readonly, true)
      assert.deepEqual(await slot.read(tx => tx.query('SELECT id FROM orders')), [{ id: 1 }])
      await assert.rejects(slot.query('DELETE FROM orders'), /read-only/)
      await assert.rejects(slot.transaction(async () => {}), /read-only/)
    }
  } finally { await ctx.fiber.dispose() }
  await assert.rejects(db.query('SELECT 1'), /closing/)
})

test('independent Agent keys and serialized plugin changes across clients', async t => {
  const { open } = await fixture(t)
  const platform = await open()
  const { credentials } = platform
  const second = await open()
  const a = await createAgent(platform, 'a')
  const b = await createAgent(platform, 'b')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(PlatformCredentials, { credentials, resolveModel: resolveModelRef, agentId: a.id })
  const provider = ctx.credentials
  const ref = credentialRef('TOKEN')
  const key = credentialKey('example', 'token')
  assert.deepEqual(await provider.describeRecord(SESSION_CREDENTIAL), { configured: true, writable: false, kind: 'grant' })
  await assert.rejects(provider.deleteRecord(SESSION_CREDENTIAL), /admin API/)
  await setCredential(credentials, a.id, ref, 'secret-1234')
  await setCredential(credentials, b.id, ref, 'other')
  assert.equal((await provider.resolve(ref))?.value, 'secret-1234')
  assert.equal((await listCredentials(credentials, a.id))[0].preview, '••••1234')
  await setCredential(credentials, a.id, ref)
  assert.equal(await provider.resolve(ref), undefined)
  assert.equal(await credentials.get(b.id, ref), 'other')
  await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? second.credentials : credentials).modifyRecord(a.id, key,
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

test('database slot keys round-trip, activation requires a binding and readonly is cumulative', async t => {
  const { dir, open } = await fixture(t)
  const platform = await open()
  const { db, credentials } = platform
  for (const slot of ['order_items', 'order-uitems', 'order-_--_u', 'a' + '_'.repeat(63)]) {
    assert.equal(databaseSlot(databaseKey(slot)), slot)
  }
  const { id } = await createAgent(platform, 'orders')
  const versions = new VersionService(db, dir)
  const slot = 'order_items'
  await db.transaction(m => m.getRepository(VersionEntity).insert({ id: 'v', agent_id: id, status: 'ready',
    base_version: 'test', artifact_path: '', created_at: 1, databases: JSON.stringify({ [slot]: { readonly: true } }) }))
  await assert.rejects(versions.activate(id, 'v'), /not bound/)
  await setDatabase(credentials, id, slot, business, true)
  await versions.activate(id, 'v')
  await credentials.modifyRecord(id, databaseKey(slot), async () => databaseRecord(business, false))
  assert.equal((await listDatabases(credentials, id))[0].readonly, false)
  await editDatabase(credentials, id, slot, { poolSize: 3, readonly: false })
  const [binding] = await listDatabases(credentials, id)
  assert.equal(binding.slot, slot)
  assert.equal(binding.poolSize, 3)
  assert.equal(binding.readonly, false)
  assert.equal(binding.effectiveReadonly, true)
  assert.equal(binding.target, 'user@localhost/business')
  await assert.rejects(setDatabase(credentials, id, slot), /required/)
})

test('a key collision rolls back the PostgreSQL migration instead of replacing a plugin record', async t => {
  const { secrets, open, openLegacy } = await fixture(t)
  const legacy = await openLegacy()
  await legacy.query(`
    CREATE TABLE dsh_cloud_schema_versions (name TEXT PRIMARY KEY, version INTEGER);
    INSERT INTO dsh_cloud_schema_versions VALUES ('business', 4);
    CREATE TABLE credentials (owner_id TEXT, kind TEXT, ref TEXT, ciphertext TEXT, readonly BOOLEAN, updated_at INTEGER);
    CREATE TABLE agent_credential_records (agent_id TEXT, key TEXT, kind TEXT, ciphertext TEXT, revision INTEGER);
  `)
  await legacy.query("INSERT INTO credentials VALUES ('one', 'database', 'orders', $1, false, 1)", [secrets.encrypt(business)])
  await legacy.query("INSERT INTO agent_credential_records VALUES ('one', 'databases/orders', 'grant', $1, 1)", [secrets.encrypt({ kind: 'grant', payload: 'plugin' })])
  await legacy.close()
  await assert.rejects(open(), /Conflicting credential keys/)
  const original = await openLegacy()
  assert.deepEqual(await original.query('SELECT version FROM dsh_cloud_schema_versions'), [{ version: 4 }])
  assert.deepEqual(await original.query('SELECT ref FROM credentials'), [{ ref: 'orders' }])
  assert.deepEqual(await original.query('SELECT key FROM agent_credential_records'), [{ key: 'databases/orders' }])
  await original.close()
})

test('v6 can resume after a committed batch without replacing any existing records', async t => {
  const { open } = await fixture(t)
  const old = await open()
  const first = await createAgent(old, 'first')
  const second = await createAgent(old, 'second')
  const previous = databaseRecord(postgres.database())
  await old.db.transaction(async m => {
    await m.getRepository(CredentialEntity).delete({ owner_id: second.id, key: SESSION_CREDENTIAL })
    await old.credentials.put(m, { owner_id: 'platform', key: 'platform/sessions', kind: 'session-database' }, previous)
    await m.query("UPDATE dsh_cloud_schema_versions SET version = 5 WHERE name = 'business'")
  })
  await old.db.close()
  const { credentials } = await open()
  assert.deepEqual(await credentials.get(first.id, SESSION_CREDENTIAL), databaseRecord(old.config))
  assert.deepEqual(await credentials.get(second.id, SESSION_CREDENTIAL), previous)
  assert.equal(await credentials.get('platform', 'platform/sessions'), undefined)
})

test('v6 refuses to replace a plugin record at the reserved session key', async t => {
  const { open } = await fixture(t)
  const old = await open()
  const { id } = await createAgent(old, 'collision')
  const plugin = { kind: 'grant' as const, payload: 'owned by a plugin' }
  await old.db.transaction(async m => {
    await old.credentials.put(m, { owner_id: id, kind: null, key: SESSION_CREDENTIAL }, plugin)
    await m.query("UPDATE dsh_cloud_schema_versions SET version = 5 WHERE name = 'business'")
  })
  await assert.rejects(open(), /duplicate key value violates unique constraint/)
  assert.deepEqual(await old.credentials.get(id, SESSION_CREDENTIAL), plugin)
})
