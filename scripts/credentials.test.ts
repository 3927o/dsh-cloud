import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { credentialKey, credentialRef } from '@deepseek-ai/dsh-credentials'
import { createAgent, CredentialEntity, openPlatformDatabase, VersionEntity } from '@dsh-cloud/database'
import { databaseKey, databaseRecord, databaseSlot, PLATFORM_OWNER, SESSION_CREDENTIAL, SecretBox } from '@dsh-cloud/platform'
import PlatformCredentials from '../apps/agent-worker/plugins/credentials.ts'
import { listCredentials, setCredential } from '../apps/api/services/credentials.ts'
import { editDatabase, listDatabases, setDatabase } from '../apps/api/services/databases.ts'
import { VersionService } from '../apps/api/services/versions.ts'

const business = { type: 'postgres' as const, url: 'postgres://user:pass@localhost/business' }
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-credentials-'))
  const config = { type: 'sqlite' as const, path: join(dir, 'platform.sqlite') }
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
  return { config, secrets, open }
}

for (const version of [3, 4]) test(`v${version} migrates secrets, bindings and plugin records into one encrypted table`, async t => {
  const { config, secrets, open } = await fixture(t)
  const legacy = new DatabaseSync(config.path)
  const session = version === 3 ? config : { type: 'sqlite' as const, path: 'custom.sqlite' }
  const token = secrets.encrypt('profile-secret')
  const record = { kind: 'api-key', key: 'key' }
  legacy.exec(`
    CREATE TABLE dsh_cloud_schema_versions (name TEXT PRIMARY KEY, version INTEGER);
    INSERT INTO dsh_cloud_schema_versions VALUES ('business', ${version});
    CREATE TABLE agent_credential_records (agent_id TEXT, key TEXT, kind TEXT, ciphertext TEXT, revision INTEGER);
  `)
  legacy.prepare("INSERT INTO agent_credential_records VALUES ('one', 'example/auth', 'api-key', ?, 1)").run(secrets.encrypt(record))
  if (version === 3) {
    legacy.exec(`
      CREATE TABLE agent_credentials (agent_id TEXT, ref TEXT, ciphertext TEXT, updated_at INTEGER);
      CREATE TABLE agent_databases (agent_id TEXT, slot TEXT, ciphertext TEXT, readonly INTEGER, updated_at INTEGER);
    `)
    legacy.prepare("INSERT INTO agent_credentials VALUES ('one', 'sessions', ?, 1)").run(token)
    legacy.prepare("INSERT INTO agent_databases VALUES ('one', 'sessions', ?, 1, 2)").run(secrets.encrypt(business))
  } else {
    legacy.exec('CREATE TABLE credentials (owner_id TEXT, kind TEXT, ref TEXT, ciphertext TEXT, readonly BOOLEAN, updated_at INTEGER, PRIMARY KEY(owner_id, kind, ref))')
    const insert = legacy.prepare("INSERT INTO credentials VALUES (?, ?, 'sessions', ?, ?, 1)")
    insert.run('one', 'secret', token, 0)
    insert.run('one', 'database', secrets.encrypt(business), 1)
    insert.run('platform', 'session-database', secrets.encrypt(session), 0)
  }
  legacy.close()

  const { db, credentials } = await open()
  const rows = await db.read(m => m.getRepository(CredentialEntity).find())
  assert.equal(rows.length, 4)
  assert.equal(rows.find(r => r.kind === 'secret')?.ciphertext, token)
  assert.equal(rows.find(r => r.kind === 'database')?.record_kind, 'grant')
  assert.equal(rows.find(r => r.record_kind === 'api-key')?.kind, null)
  assert.equal(await credentials.get('one', 'sessions'), 'profile-secret')
  assert.deepEqual(await credentials.get('one', databaseKey('sessions')), databaseRecord(business, true))
  assert.deepEqual(await credentials.get('one', 'example/auth'), record)
  assert.deepEqual(await db.read(m => m.query("SELECT name FROM sqlite_master WHERE name IN ('agent_credentials','agent_databases','agent_credential_records','credentials_v4')")), [])
  await db.close()
  const reopened = await open()
  assert.deepEqual(await reopened.credentials.get(PLATFORM_OWNER, SESSION_CREDENTIAL), databaseRecord(session))
})

test('independent Agent keys and serialized plugin changes across clients', async t => {
  const { open } = await fixture(t)
  const { db, credentials } = await open()
  const second = await open()
  const a = await createAgent(db, 'a')
  const b = await createAgent(db, 'b')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(PlatformCredentials, { credentials, agentId: a.id })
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
  const { config, open } = await fixture(t)
  const { db, credentials } = await open()
  for (const slot of ['order_items', 'order-uitems', 'order-_--_u', 'a' + '_'.repeat(63)]) {
    assert.equal(databaseSlot(databaseKey(slot)), slot)
  }
  const { id } = await createAgent(db, 'orders')
  const versions = new VersionService(db, config.path)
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

test('a key collision rolls back the SQLite migration instead of replacing a plugin record', async t => {
  const { config, secrets, open } = await fixture(t)
  const legacy = new DatabaseSync(config.path)
  legacy.exec(`
    CREATE TABLE dsh_cloud_schema_versions (name TEXT PRIMARY KEY, version INTEGER);
    INSERT INTO dsh_cloud_schema_versions VALUES ('business', 4);
    CREATE TABLE credentials (owner_id TEXT, kind TEXT, ref TEXT, ciphertext TEXT, readonly BOOLEAN, updated_at INTEGER);
    CREATE TABLE agent_credential_records (agent_id TEXT, key TEXT, kind TEXT, ciphertext TEXT, revision INTEGER);
  `)
  legacy.prepare("INSERT INTO credentials VALUES ('one', 'database', 'orders', ?, 0, 1)").run(secrets.encrypt(business))
  legacy.prepare("INSERT INTO agent_credential_records VALUES ('one', 'databases/orders', 'grant', ?, 1)").run(secrets.encrypt({ kind: 'grant', payload: 'plugin' }))
  legacy.close()
  await assert.rejects(open(), /Conflicting credential keys/)
  const original = new DatabaseSync(config.path)
  assert.equal(original.prepare('SELECT version FROM dsh_cloud_schema_versions').get()?.version, 4)
  assert.equal(original.prepare('SELECT ref FROM credentials').get()?.ref, 'orders')
  assert.equal(original.prepare('SELECT key FROM agent_credential_records').get()?.key, 'databases/orders')
  original.close()
})
