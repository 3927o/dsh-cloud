import { databaseConfig, loadEnvironment, platformConfig, redisConfig } from '@dsh-cloud/config'
import type { RunJob } from '@dsh-cloud/contracts'
import { openPlatformDatabase, workerVersions, type VersionRow } from '@dsh-cloud/platform-database'
import { SecretBox } from '@dsh-cloud/platform'
import { CancelChannel, QueueWorker, versionQueueName } from '@dsh-cloud/queue'
import { runtimeDriver, type RuntimeInstance } from '@dsh-cloud/runtime-driver'
import { RuntimeCredentials } from './credentials.ts'
import { AgentRunHandler } from './run-handler.ts'
import { listenForRuntimes } from './runtime-server.ts'

loadEnvironment()
const driver = runtimeDriver(process.env.RUNTIME_DRIVER)
const endpoint = driver.endpoint(process.env.RUNTIME_CALLBACK_URL)
const redis = redisConfig()
const consumerOptions = { concurrency: Number(process.env.WORKER_CONCURRENCY || 3), lockDuration: Number(process.env.WORKER_LOCK_MS || 30_000) }
const { db, credentials } = await openPlatformDatabase(databaseConfig(), new SecretBox(platformConfig().masterKey))
const server = await listenForRuntimes(endpoint, new RuntimeCredentials(credentials))
const cancel = new CancelChannel(redis)

interface Instance {
  handler: AgentRunHandler
  stop(): void
  done: Promise<void>
}
type Version = Pick<VersionRow, 'id' | 'agent_id' | 'artifact_path'>
const instances = new Map<string, Instance>()
const retries = new Map<string, { failures: number; after: number }>()

function launch(version: Version): Instance {
  const { id, agent_id: agentId } = version
  const ticket = server.issue(agentId, id)
  const { identity, channel } = ticket
  const handler = new AgentRunHandler(db, channel, identity)
  const shutdown = Promise.withResolvers<void>()
  const started = Date.now()
  let stopping = false

  async function serve() {
    let runtime: RuntimeInstance | undefined
    let consumer: QueueWorker<RunJob> | undefined
    const deadline = setTimeout(() => channel.close(new Error('Runtime startup timed out')), 60_000)
    try {
      runtime = await driver.startRuntime(version.artifact_path, ticket.connection)
      void runtime.exited.then(() => channel.exited(), error => channel.exited(error))
      const ended = Promise.race([shutdown.promise, channel.closed])
      const beforeReady = await Promise.race([channel.ready, ended])
      clearTimeout(deadline)
      if (beforeReady) throw beforeReady
      if (stopping) return
      consumer = new QueueWorker<RunJob>({ ...redis, queueName: versionQueueName(agentId, id) }, {
        execute: async (job, signal) => channel.disconnected ? 'defer' : handler.execute(job.data.runId, signal),
        deliveryFailed: (job, error) => handler.deliveryFailed(job.data.runId, error),
      }, consumerOptions)
      console.log(`[Worker] Ready ${agentId}/${id} runtime=${identity.runtimeId}`)
      const result = await Promise.race([consumer.start(), ended])
      if (result) throw result
    } finally {
      clearTimeout(deadline)
      // Stop fetching first. Graceful Worker shutdown allows in-flight turns to finish.
      const grace = setTimeout(() => channel.close(new Error('Worker shutting down')), 30_000)
      try {
        await consumer?.stop(true)
        if (stopping) await channel.drain()
      } finally {
        clearTimeout(grace)
        ticket.revoke()
        await Promise.all([runtime?.stop(), channel.settled()])
      }
    }
  }

  const done = serve().catch(error => {
    if (stopping) {
      console.error(`[Worker] Failed to stop ${id}`, error)
      return
    }
    const failures = Date.now() - started > 60_000 ? 1 : (retries.get(id)?.failures ?? 0) + 1
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(failures - 1, 5))
    retries.set(id, { failures, after: Date.now() + delay })
    console.error(`[Worker] Runtime ${id} failed, retry in ${delay}ms`, error)
  }).finally(() => instances.delete(id))

  return { handler, done, stop() { stopping = true; shutdown.resolve() } }
}

let closing = false
let polling: Promise<void> | undefined
async function reconcile() {
  const desired = new Map((await db.read(workerVersions)).map(version => [version.id, version]))
  if (closing) return
  for (const [id, state] of instances) if (!desired.has(id)) state.stop()
  for (const id of retries.keys()) if (!desired.has(id)) retries.delete(id)
  for (const [id, version] of desired) {
    if (!instances.has(id) && (retries.get(id)?.after ?? 0) <= Date.now()) instances.set(id, launch(version))
  }
}

function poll() {
  return polling ??= reconcile().catch(error => console.error('[Worker] Reconcile failed', error))
    .finally(() => { polling = undefined })
}

await cancel.subscribe(id => { for (const state of instances.values()) state.handler.cancel(id) })
const timer = setInterval(() => void poll(), 1000)
async function close() {
  if (closing) return
  closing = true
  clearInterval(timer)
  await polling
  for (const state of instances.values()) state.stop()
  await Promise.all([...instances.values()].map(state => state.done))
  await server.close()
  await cancel.close()
  await db.close()
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void close())
await poll()
