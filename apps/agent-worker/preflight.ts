/** Isolated boot with the production host plugins backed only by temporary stores. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { businessModels } from '@dsh-cloud/database'
import { createDatabase } from '@dsh-cloud/database-client'
import { PlatformStore, SecretBox } from '@dsh-cloud/platform'
import { BASE_VERSION, inspectProfile } from '@dsh-cloud/platform/profiles'
import { AgentRuntime } from './runtime/index.ts'

const dir = await mkdtemp(join(tmpdir(), 'dsh-preflight-'))
const config = { type: 'sqlite' as const, path: join(dir, 'empty.sqlite') }
const logs: { level: string; message: string }[] = []
const db = await createDatabase(config, businessModels(config))
const store = new PlatformStore(db, new SecretBox(randomBytes(32).toString('base64')))
let runtime: AgentRuntime | undefined
try {
  const profileDir = process.argv[2]!
  const { slots, versions } = await inspectProfile(profileDir)
  const base = JSON.parse(await readFile(join(profileDir, 'node_modules/@dsh-cloud/profile-base/package.json'), 'utf8'))
  if (base.version !== BASE_VERSION) throw new Error(`Installed profile-base version mismatch: ${base.version}`)
  const agent = await store.createAgent('preflight')
  for (const slot of Object.keys(slots)) await store.setDatabase(agent.id, slot, config, true)
  runtime = new AgentRuntime({ profileDir, agentId: agent.id, store, slots, sessionDatabase: config,
    onLog: (level, message) => logs.push({ level, message }) })
  await runtime.init()
  process.send?.({ ok: true, slots, versions, logs })
} catch (error) {
  process.send?.({ ok: false, error: error instanceof Error ? error.message : String(error), logs })
  process.exitCode = 1
} finally {
  await runtime?.dispose()
  await db.close()
  await rm(dir, { recursive: true, force: true })
}
