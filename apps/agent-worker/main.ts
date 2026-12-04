/** Independent Agent execution process: one uploaded profile, consumed from one Redis queue. */
import { businessModels } from '@dsh-cloud/database'
import { createDatabase } from '@dsh-cloud/database-client'
import { databaseConfig, loadEnvironment, profileConfig, redisConfig } from '@dsh-cloud/config'
import { QueueWorker } from '@dsh-cloud/queue'
import type { RunJob } from '@dsh-cloud/contracts'
import { AgentRunHandler } from './run-handler.ts'
import { AgentRuntime } from './runtime/index.ts'

loadEnvironment()
const dbConfig = databaseConfig()
const profile = profileConfig()
const runtime = new AgentRuntime({ ...profile, sessionDatabase: databaseConfig('SESSION_') })
const db = await createDatabase(dbConfig, businessModels(dbConfig))
let worker: QueueWorker<RunJob> | undefined
let deadline: NodeJS.Timeout | undefined
try {
  const handler = new AgentRunHandler(db, runtime)
  const consumer = worker = new QueueWorker<RunJob>(redisConfig(), {
    execute: (job, signal) => handler.execute(job.data.runId, signal),
    deliveryFailed: (job, error) => handler.deliveryFailed(job.data.runId, error),
  }, { lockDuration: Number(process.env.WORKER_LOCK_MS || 30000), concurrency: Number(process.env.WORKER_CONCURRENCY || 3) })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      if (deadline) return
      // A non-cooperative tool may outlive cancellation; Redis redelivery will mark the run interrupted.
      deadline = setTimeout(() => process.exit(1), 10_000).unref()
      consumer.stop().catch(error => console.error('[Worker] Shutdown failed:', error))
    })
  }
  await runtime.init()
  await worker.ready()
  console.log(`[Worker] Ready: ${profile.profileDir}`)
  await worker.start()
} catch (error) {
  console.error('[Worker] Fatal error:', error)
  process.exitCode = 1
} finally {
  try {
    try { await worker?.stop() } finally {
      try { await runtime.dispose() } finally { await db.close() }
    }
  } finally {
    clearTimeout(deadline)
  }
}
