import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { businessModels } from '@dsh-cloud/database'
import { createDatabase } from '@dsh-cloud/database-client'
import { databaseConfig, loadEnvironment, platformConfig, redisConfig } from '@dsh-cloud/config'
import { QueueWorker, CancelChannel, versionQueueName } from '@dsh-cloud/queue'
import { PlatformStore, SecretBox } from '@dsh-cloud/platform'
import { copyProfile, readProfile } from '@dsh-cloud/platform/profiles'
import type { RunJob } from '@dsh-cloud/contracts'
import { AgentRunHandler } from './run-handler.ts'
import { AgentRuntime } from './runtime/index.ts'

loadEnvironment()
const [agentId, versionId] = process.argv.slice(2)
if (!agentId || !versionId) throw new Error('Worker requires agentId and versionId; normally started by Supervisor')
const config = databaseConfig()
const sessionConfig = databaseConfig('SESSION_')
const redis = redisConfig()
const { masterKey } = platformConfig()
const consumerOptions = { concurrency: Number(process.env.WORKER_CONCURRENCY || 3), lockDuration: Number(process.env.WORKER_LOCK_MS || 30_000) }
// Profile code receives host services, never the platform's deployment secrets.
for (const key of Object.keys(process.env)) {
  if (/^(PLATFORM_|(?:SESSION_)?DATABASE_|REDIS_|DSH_CLOUD_ENV_FILE$)/i.test(key)) delete process.env[key]
}
const db = await createDatabase(config, businessModels(config))
const store = new PlatformStore(db, new SecretBox(masterKey))
const temp = await mkdtemp(join(tmpdir(), 'dsh-worker-'))
let runtime: AgentRuntime | undefined
let worker: QueueWorker<RunJob> | undefined
let channel: CancelChannel | undefined
let closing: Promise<void> | undefined
let stopping = false
function stop(graceful: boolean) {
  stopping = true
  return worker ? closing ??= worker.stop(graceful) : Promise.resolve()
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void stop(false))
process.on('message', (message: { type: string }) => { if (message.type === 'drain' || message.type === 'shutdown') void stop(true) })
process.once('disconnect', () => void stop(false))
try {
  const version = await store.version(agentId, versionId)
  if (version.status !== 'ready') throw new Error('Worker version is not ready')
  const profileDir = join(temp, 'profile')
  await copyProfile(version.artifact_path, profileDir)
  const { slots } = await readProfile(profileDir)
  runtime = new AgentRuntime({ profileDir, agentId, store, slots, sessionDatabase: sessionConfig })
  await runtime.init()
  const handler = new AgentRunHandler(db, runtime)
  channel = new CancelChannel(redis)
  await channel.subscribe(id => handler.cancel(id))
  worker = new QueueWorker<RunJob>({ ...redis, queueName: versionQueueName(agentId, versionId) }, {
    execute: (job, signal) => handler.execute(job.data.runId, signal),
    deliveryFailed: (job, error) => handler.deliveryFailed(job.data.runId, error),
  }, consumerOptions)
  await worker.ready()
  console.log(`[Worker] Ready ${agentId}/${versionId}`)
  process.send?.({ type: 'ready' })
  if (!stopping) await worker.start()
} catch (error) {
  console.error('[Worker] Fatal:', error)
  process.exitCode = 1
} finally {
  await stop(false)
  await channel?.close()
  await runtime?.dispose()
  await db.close()
  await rm(temp, { recursive: true, force: true })
  if (process.connected) process.disconnect?.()
}
