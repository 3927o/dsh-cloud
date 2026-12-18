import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DatabasePool } from '@dsh-cloud/database-client'
import { platformDrivers } from '@dsh-cloud/database/drivers'
import { sessionModels } from '@dsh-cloud/database/session'

test('all slots expose the same SQL transaction and roll back failed writes', async () => {
  const target = { config: { type: 'sqlite' as const, path: ':memory:' }, readonly: false }
  for (const models of [undefined, sessionModels]) {
    const pool = new DatabasePool(platformDrivers, models)
    try {
      await pool.use(target, async db => {
        assert.equal('orm' in db, false)
        await db.query('CREATE TABLE items (id INTEGER)')
        await assert.rejects(db.transaction(async tx => {
          assert.equal('getRepository' in tx, false)
          assert.equal(await tx.execute('INSERT INTO items VALUES (?)', [1]), 1)
          assert.deepEqual(await tx.query('SELECT id FROM items'), [{ id: 1 }])
          throw new Error('rollback')
        }), /rollback/)
        assert.deepEqual(await db.read(tx => tx.query('SELECT id FROM items')), [])
      })
    } finally { await pool.close() }
  }
})

test('concurrent opens share initialization, retry failures and evict only idle targets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pool-'))
  const target = { config: { type: 'sqlite' as const, path: join(dir, 'db.sqlite') }, readonly: false }
  let opens = 0
  const pool = new DatabasePool(platformDrivers, () => ({
    entities: [],
    async initialize() { if (++opens === 1) throw new Error('failed to initialize') },
  }))
  t.after(async () => {
    await pool.close()
    await rm(dir, { recursive: true, force: true })
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await assert.rejects(pool.acquire(target), /failed to initialize/)
  const [first, second] = await Promise.all([pool.acquire(target), pool.acquire(target)])
  assert.equal(opens, 2)
  first.release()
  t.mock.timers.tick(61_000)
  assert.deepEqual(await second.query('SELECT 1 AS value'), [{ value: 1 }])
  second.release()
  t.mock.timers.tick(61_000)
  await pool.use(target, db => db.query('SELECT 1'))
  assert.equal(opens, 3)
})
