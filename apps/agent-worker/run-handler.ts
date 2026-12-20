import { randomUUID } from 'node:crypto'
import type { DatabaseAccess } from '@dsh-cloud/database-client'
import { RunRepository, RunOwnershipLostError, type TimedEvent } from '@dsh-cloud/platform-database'
import { isTerminalRun, type RunEventPayload, type TerminalRunStatus } from '@dsh-cloud/contracts'
import type { AgentExecutor } from '@dsh-cloud/contracts/runtime'
import { appendEvent, sessionBatch, toRunEvent } from './event-buffer.ts'

export class RunCancelled extends Error {}
const BATCH_MS = 100
const MAX_OUTSTANDING = 4096

interface RunTarget { agentId: string; versionId: string }

export class AgentRunHandler {
  private readonly db: DatabaseAccess
  private readonly executor: AgentExecutor
  private readonly running = new Map<string, AbortController>()
  private readonly identity: RunTarget
  constructor(db: DatabaseAccess, executor: AgentExecutor, identity: RunTarget) {
    this.db = db
    this.executor = executor
    this.identity = identity
  }
  cancel(id: string): void { this.running.get(id)?.abort(new RunCancelled('Cancelled by caller')) }

  private async lockPending(runs: RunRepository, id: string) {
    const run = await runs.lock(id)
    if (run && run.agent_id === this.identity.agentId && run.agent_version_id === this.identity.versionId
      && !isTerminalRun(run.status)) return run
  }

  async execute(runId: string, signal: AbortSignal): Promise<'done'> {
    signal.throwIfAborted()
    const token = randomUUID()
    const admission = await this.db.transaction(async manager => {
      const runs = new RunRepository(manager)
      const run = await this.lockPending(runs, runId)
      if (!run) return
      if (run.status === 'running') { await runs.failLocked(run, 'Execution was interrupted'); return }
      await runs.start(runId, token)
      return run
    })
    if (!admission) return 'done'
    const controller = new AbortController()
    this.running.set(runId, controller)
    const executionSignal = AbortSignal.any([signal, controller.signal])
    let timer: NodeJS.Timeout | undefined
    let buffered: TimedEvent[] = []
    let outstanding = 0
    let pending = Promise.resolve()
    const flush = () => {
      timer = undefined
      if (!buffered.length) return
      const batch = buffered; buffered = []
      pending = pending.then(() => this.commit(runId, token, batch)).finally(() => { outstanding -= batch.length })
      void pending.catch(error => controller.abort(error))
    }
    const enqueue = (event: RunEventPayload) => {
      if (appendEvent(buffered, event)) outstanding++
      if (outstanding > MAX_OUTSTANDING) { controller.abort(new Error('Run event persistence cannot keep up')); return }
      timer ??= setTimeout(flush, BATCH_MS)
    }
    try {
      const current = await this.db.read(m => new RunRepository(m).find(runId))
      if (current?.cancel_requested) this.cancel(runId)
      executionSignal.throwIfAborted()
      enqueue({ type: 'run.started', data: { runId, sessionId: admission.session_id, agentVersionId: admission.agent_version_id } })
      const status = await this.executor.execute({ id: runId, sessionId: admission.session_id, input: admission.input, model: admission.model ?? undefined,
        context: admission.context ? JSON.parse(admission.context) : undefined }, executionSignal, event => {
        try { enqueue(toRunEvent(event)) } catch (error) { controller.abort(error) }
      })
      clearTimeout(timer)
      await pending
      executionSignal.throwIfAborted()
      buffered.push({ event: { type: `run.${status}`, data: {} }, time: Date.now() })
      await this.commit(runId, token, buffered, { status, error: null })
    } catch (error) {
      clearTimeout(timer)
      const persisted = await pending.then(() => true, () => false)
      const cause = executionSignal.aborted ? executionSignal.reason : error
      const status = cause instanceof RunCancelled ? 'cancelled' : 'failed'
      const message = status === 'failed' ? (cause instanceof Error ? cause.message : String(cause)) : null
      if (message) console.error(`[AgentRun] ${runId}: ${message}`)
      const tail = persisted ? buffered.filter(value => value.event.type !== 'run.completed' && value.event.type !== 'run.cancelled') : []
      tail.push({ event: { type: `run.${status}`, data: message ? { error: message } : {} }, time: Date.now() })
      try { await this.commit(runId, token, tail, { status, error: message }) }
      catch (failure) { if (!(failure instanceof RunOwnershipLostError)) throw failure }
    } finally { clearTimeout(timer); this.running.delete(runId) }
    return 'done'
  }
  private commit(id: string, token: string, events: TimedEvent[], settle?: { status: TerminalRunStatus; error: string | null }): Promise<void> {
    const batch = sessionBatch(events)
    return this.db.transaction(manager => new RunRepository(manager).commitOwned(id, token, events, batch, settle))
  }
  async deliveryFailed(id: string, error: Error): Promise<void> {
    console.error(`[AgentRun] Delivery failed for ${id}:`, error)
    await this.db.transaction(async manager => {
      const runs = new RunRepository(manager)
      const run = await this.lockPending(runs, id)
      if (run) await runs.failLocked(run, 'Delivery failed')
    })
  }
}
