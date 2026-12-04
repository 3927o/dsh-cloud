/**
 * Run admission and event commits; database ownership stays in main.ts.
 *
 * Kept from ghost: transactional admission, at-most-once execution (a redelivered `running`
 * run is failed, never re-executed), owner-token CAS on every commit, 100ms batching and the
 * backlog guard. Removed: the presentation projection, the `messages` table and same-session
 * deferral — a busy session is rejected, not queued.
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseAccess } from '@dsh-cloud/database-client'
import { RunRepository, RunOwnershipLostError, type TimedEvent } from '@dsh-cloud/database'
import { isTerminalRun, type RunEventPayload, type RunModel } from '@dsh-cloud/contracts'
import type { AgentExecutor, AgentRuntimeEvent } from './runtime/events.ts'

const BATCH_MS = 100
const MAX_OUTSTANDING = 4096

/** Native events pass through unchanged, except the stream copy already carried by live frames. */
export function toRunEvent(input: AgentRuntimeEvent): RunEventPayload {
  if (input.type === 'assistant-stream') return { type: 'assistant.stream', data: input.frame }
  const event = input.event
  if ((event.type === 'assistant/message' || event.type === 'assistant/attempt') && 'stream' in event.data) {
    const { stream: _stream, ...data } = event.data as typeof event.data & { stream?: unknown }
    return { type: 'session.event', data: { ...event, data } }
  }
  return { type: 'session.event', data: event }
}

export class AgentRunHandler {
  private readonly db: DatabaseAccess
  private readonly executor: AgentExecutor
  constructor(db: DatabaseAccess, executor: AgentExecutor) { this.db = db; this.executor = executor }

  async execute(runId: string, signal: AbortSignal): Promise<'done'> {
    signal.throwIfAborted()
    const token = randomUUID()
    const admission = await this.db.transaction(async manager => {
      const runs = new RunRepository(manager)
      const run = await runs.find(runId)
      if (!run || isTerminalRun(run.status)) return undefined
      if (run.status === 'running') {
        await runs.failUnfinished(runId, 'Execution was interrupted')
        return undefined
      }
      if (await runs.hasOtherRunning(runId, run.session_id)) {
        await runs.failUnfinished(runId, 'SESSION_BUSY: another run of this session is still running')
        return undefined
      }
      await runs.start(runId, token)
      return run
    })
    if (!admission) return 'done'

    const controller = new AbortController()
    const executionSignal = AbortSignal.any([signal, controller.signal])
    let timer: NodeJS.Timeout | undefined
    let buffered: TimedEvent[] = []
    let outstanding = 0
    let pending = Promise.resolve()
    let finishing = false
    const flush = () => {
      timer = undefined
      if (!buffered.length) return
      const batch = buffered
      buffered = []
      pending = pending.then(() => this.commit(runId, token, batch)).finally(() => { outstanding -= batch.length })
      // Keep the rejection observable to the final drain; stop model work promptly.
      void pending.catch(error => controller.abort(error))
    }
    const enqueue = (event: RunEventPayload) => {
      buffered.push({ event, time: Date.now() })
      if (++outstanding > MAX_OUTSTANDING) { controller.abort(new Error('Run event persistence cannot keep up')); return }
      timer ??= setTimeout(flush, BATCH_MS)
    }

    try {
      enqueue({ type: 'run.started' })
      const model = admission.model ? JSON.parse(admission.model) as RunModel : undefined
      await this.executor.execute({ id: runId, sessionId: admission.session_id, input: admission.input, model }, executionSignal, event => {
        if (executionSignal.aborted || finishing) return
        try { enqueue(toRunEvent(event)) } catch (error) { controller.abort(error) }
      })
      finishing = true
      clearTimeout(timer)
      await pending
      executionSignal.throwIfAborted()
      buffered.push({ event: { type: 'run.completed' }, time: Date.now() })
      await this.commit(runId, token, buffered, { status: 'completed', error: null })
    } catch (error) {
      finishing = true
      clearTimeout(timer)
      const persisted = await pending.then(() => true, () => false)
      console.error(`[AgentRun] ${runId}:`, error)
      const message = executionSignal.aborted ? 'Execution was interrupted' : `Execution failed: ${error instanceof Error ? error.message : String(error)}`
      // A failed batch left a gap; drop unsent events rather than commit them out of order.
      const tail = persisted ? buffered.filter(value => value.event.type !== 'run.completed') : []
      tail.push({ event: { type: 'run.failed', error: message }, time: Date.now() })
      try { await this.commit(runId, token, tail, { status: 'failed', error: message }) }
      catch (failure) { if (!(failure instanceof RunOwnershipLostError)) throw failure }
    } finally { clearTimeout(timer) }
    return 'done'
  }

  private commit(id: string, token: string, events: TimedEvent[], settle?: { status: 'completed' | 'failed'; error: string | null }): Promise<void> {
    return this.db.transaction(manager => new RunRepository(manager).commitOwned(id, token, events, settle))
  }

  async deliveryFailed(id: string, error: Error): Promise<void> {
    console.error(`[AgentRun] Delivery failed for ${id}:`, error)
    await this.db.transaction(async manager => {
      const runs = new RunRepository(manager)
      if (await runs.find(id)) await runs.failUnfinished(id, 'Delivery failed')
    })
  }
}
