/** Redis/BullMQ transport. No business-database or Agent-runtime dependency. */
import { DelayedError, Queue, Worker, type RedisOptions, type JobsOptions } from 'bullmq'
import { Redis } from 'ioredis'

export interface RedisQueueConfig { url: string; queueName: string }
export interface QueueJob<T> { id: string; name: string; data: T }
export interface JobHandler<T> {
  execute(job: QueueJob<T>, signal: AbortSignal): Promise<'done' | 'defer'>
  deliveryFailed(job: QueueJob<T>, error: Error): void | Promise<void>
}
export type DeliveryOptions = Pick<JobsOptions, 'attempts' | 'backoff' | 'removeOnComplete' | 'removeOnFail'>
export interface ConsumerOptions {
  concurrency?: number
  lockDuration?: number
  deferDelayMs?: number
  maxStalledCount?: number
}

function connection(config: RedisQueueConfig, consumer: boolean): RedisOptions {
  const url = new URL(config.url)
  if (!['redis:', 'rediss:'].includes(url.protocol)) throw new Error('REDIS_URL must use redis:// or rediss://')
  return {
    host: url.hostname, port: Number(url.port || 6379),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: Number(url.pathname.slice(1) || 0),
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
    maxRetriesPerRequest: consumer ? null : 1,
    enableOfflineQueue: consumer,
    connectTimeout: 2000,
    retryStrategy: attempt => Math.min(attempt * 100, 2000),
    ...(consumer ? {} : { commandTimeout: 2000 }),
  }
}

export class RedisQueue<T> {
  private readonly redis: Redis
  private readonly config: RedisQueueConfig
  private readonly deliveryOptions: DeliveryOptions

  constructor(config: RedisQueueConfig, deliveryOptions: DeliveryOptions = {}) {
    this.config = config
    this.deliveryOptions = deliveryOptions
    this.redis = new Redis(connection(config, false))
    // Callers receive delivery errors from publish() and decide whether to retry.
    this.redis.on('error', () => {})
  }

  async publish(id: string, name: string, data: T, queueName = this.config.queueName): Promise<void> {
    if (this.redis.status !== 'ready') throw new Error('Redis is unavailable')
    // Queue handles are short-lived; all destinations share this publisher's Redis connection.
    const queue = new Queue<T, void, string, T, void, string>(queueName, {
      connection: this.redis,
      defaultJobOptions: this.deliveryOptions,
    })
    // Redis emits connection errors separately; publish() owns their delivery outcome.
    queue.on('error', () => {})
    try {
      await queue.add(name, data, { jobId: id })
    } finally { await queue.close() }
  }

  async close(): Promise<void> {
    this.redis.disconnect()
  }
}

export class QueueWorker<T> {
  private readonly worker: Worker<T>
  private readonly active = new Map<string, AbortController>()
  private readonly stopping = new AbortController()
  private readonly failures = new Set<Promise<void>>()

  constructor(config: RedisQueueConfig, handler: JobHandler<T>, options: ConsumerOptions = {}) {
    const { lockDuration = 30_000, concurrency = 1, deferDelayMs = 250, maxStalledCount = 1 } = options
    if (!Number.isFinite(lockDuration) || lockDuration < 1000) throw new Error('lockDuration must be at least 1000ms')
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('concurrency must be a positive integer')
    this.worker = new Worker<T>(config.queueName, async (job, token) => {
      const controller = new AbortController()
      this.active.set(job.id!, controller)
      try {
        const signal = AbortSignal.any([this.stopping.signal, controller.signal])
        const result = signal.aborted ? 'defer' : await handler.execute({ id: job.id!, name: job.name, data: job.data }, signal)
        if (result === 'defer') {
          await job.moveToDelayed(Date.now() + deferDelayMs, token)
          throw new DelayedError()
        }
      } finally {
        this.active.delete(job.id!)
      }
    }, {
      connection: connection(config, true), autorun: false, concurrency,
      lockDuration, stalledInterval: Math.min(lockDuration, 5000), maxStalledCount,
    })
    this.worker.on('lockRenewalFailed', ids => {
      for (const id of ids) this.active.get(id)?.abort(new Error('Redis job ownership lost'))
    })
    this.worker.on('error', error => {
      for (const controller of this.active.values()) controller.abort(error)
      console.error('[QueueWorker]', error.message)
    })
    this.worker.on('failed', (job, error) => {
      if (job && (job.attemptsMade >= (job.opts.attempts ?? 1) || error.name === 'UnrecoverableError')) {
        const pending = Promise.resolve().then(() => handler.deliveryFailed({ id: job.id!, name: job.name, data: job.data }, error)).catch(failure => { console.error('[QueueWorker]', failure) })
        this.failures.add(pending)
        void pending.finally(() => this.failures.delete(pending))
      }
    })
  }

  async ready(): Promise<void> { await this.worker.waitUntilReady() }
  async start(): Promise<void> { await this.worker.run() }

  async stop(graceful = false): Promise<void> {
    if (!graceful) this.stopping.abort(new Error('Worker shutting down'))
    await this.worker.close()
    await Promise.all([...this.failures])
  }
}

/** BullMQ forbids colons in queue names. */
export const versionQueueName = (agentId: string, versionId: string) => `agent-${agentId}-${versionId}`

export class CancelChannel {
  private readonly publisher: Redis
  private subscriber?: Redis
  private readonly config: RedisQueueConfig
  constructor(config: RedisQueueConfig) {
    this.config = config
    this.publisher = new Redis(connection(config, false))
    this.publisher.on('error', () => {})
  }
  async publish(runId: string): Promise<void> { await this.publisher.publish('dsh-cloud:cancel', runId) }
  async subscribe(cancel: (runId: string) => void): Promise<void> {
    this.subscriber = new Redis(connection(this.config, true))
    this.subscriber.on('error', error => console.error('[Cancel]', error.message))
    this.subscriber.on('message', (_channel, id) => cancel(id))
    await this.subscriber.subscribe('dsh-cloud:cancel')
  }
  async close(): Promise<void> { this.subscriber?.disconnect(); this.publisher.disconnect() }
}
