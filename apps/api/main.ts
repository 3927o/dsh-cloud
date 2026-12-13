import { openPlatformDatabase, outboxStore, RunRepository } from '@dsh-cloud/database'
import { RedisQueue, CancelChannel, versionQueueName } from '@dsh-cloud/queue'
import type { RunJob } from '@dsh-cloud/contracts'
import { databaseConfig, loadEnvironment, platformConfig, redisConfig } from '@dsh-cloud/config'
import { openSessionDatabase } from '@dsh-cloud/database/session'
import { databaseCredential, PLATFORM_OWNER, SESSION_CREDENTIAL, SecretBox } from '@dsh-cloud/platform'
import { ApiKeyService } from './services/api-keys.ts'
import { RunService } from './services/runs.ts'
import { VersionService } from './services/versions.ts'
import { OutboxDispatcher } from './outbox-dispatcher.ts'
import { createServer } from './server.ts'

loadEnvironment()
const config = databaseConfig()
const platform = platformConfig()
const secrets = new SecretBox(platform.masterKey)
const { db, credentials } = await openPlatformDatabase(config, secrets)
const session = databaseCredential(await credentials.get(PLATFORM_OWNER, SESSION_CREDENTIAL))
const sessionDb = await openSessionDatabase(session.config)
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
  server = await createServer({ db, credentials, apiKeys: new ApiKeyService(db, secrets), runs: new RunService(db, id => cancel.publish(id)),
    versions: new VersionService(db, platform.artifactsDir), sessionDb, adminKey: platform.adminKey,
    corsOrigins: (process.env.CORS_ORIGINS ?? '').split(',').filter(Boolean) })
  server.addHook('onClose', close)
  dispatcher.start()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void server!.close())
  await server.listen({ host: process.env.HOST || '0.0.0.0', port: Number(process.env.PORT || 3000) })
} catch (error) {
  console.error('[API]', error); process.exitCode = 1
  await server?.close(); await close()
}
