import { businessModels, outboxStore, RunRepository } from '@dsh-cloud/database'
import { sessionModels } from '@dsh-cloud/database/session'
import { createDatabase } from '@dsh-cloud/database-client'
import { RedisQueue, CancelChannel, versionQueueName } from '@dsh-cloud/queue'
import type { RunJob } from '@dsh-cloud/contracts'
import { databaseConfig, loadEnvironment, platformConfig, redisConfig } from '@dsh-cloud/config'
import { PlatformStore, SecretBox } from '@dsh-cloud/platform'
import { RunService } from './run-service.ts'
import { VersionService } from './version-service.ts'
import { OutboxDispatcher } from './outbox-dispatcher.ts'
import { createServer } from './server.ts'

loadEnvironment()
const config = databaseConfig()
const platform = platformConfig()
const db = await createDatabase(config, businessModels(config))
const sessionConfig = databaseConfig('SESSION_')
const sessionDb = await createDatabase(sessionConfig, sessionModels(sessionConfig))
const store = new PlatformStore(db, new SecretBox(platform.masterKey))
const queue = new RedisQueue<RunJob>(redisConfig(), { attempts: 3, backoff: { type: 'exponential', delay: 1000 }, removeOnComplete: 1000, removeOnFail: 1000 })
const cancel = new CancelChannel(redisConfig())
const dispatcher = new OutboxDispatcher(outboxStore(db), { publish: async runId => {
  const run = await db.read(m => new RunRepository(m).find(runId))
  if (!run || run.status !== 'queued') return
  const name = versionQueueName(run.agent_id, run.agent_version_id)
  await queue.publish(runId, 'agent-run', { runId }, name)
} })
let server: Awaited<ReturnType<typeof createServer>> | undefined
let closing: Promise<void> | undefined
const close = () => closing ??= (async () => {
  await dispatcher.stop()
  await queue.close()
  await cancel.close(); await sessionDb.close(); await db.close()
})()
try {
  server = await createServer({ store, runs: new RunService(store, id => cancel.publish(id)),
    versions: new VersionService(store, platform.artifactsDir), sessionDb, adminKey: platform.adminKey,
    corsOrigins: (process.env.CORS_ORIGINS ?? '').split(',').filter(Boolean) })
  server.addHook('onClose', close)
  dispatcher.start()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void server!.close())
  await server.listen({ host: process.env.HOST || '0.0.0.0', port: Number(process.env.PORT || 3000) })
} catch (error) {
  console.error('[API]', error); process.exitCode = 1
  await server?.close(); await close()
}
