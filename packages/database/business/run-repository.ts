import { In, MoreThan, Not } from 'typeorm'
import type { EntityManager } from '@dsh-cloud/database-client'
import type { RunEvent, RunEventPayload, RunModel, RunSnapshot, RunStatus } from '@dsh-cloud/contracts'
import { RunEntity, RunEventEntity, type RunRow } from './entities.ts'

export class RunOwnershipLostError extends Error {}
export type TimedEvent = { event: RunEventPayload; time: number }

export function toSnapshot(row: RunRow): RunSnapshot {
  return { id: row.id, sessionId: row.session_id, status: row.status, input: row.input,
    model: row.model ? JSON.parse(row.model) as RunModel : null, error: row.error,
    lastEventSeq: row.event_sequence, createdAt: row.created_at, updatedAt: row.updated_at }
}

function serialize({ event, time }: TimedEvent) {
  const { type, ...data } = event
  return { type, data: JSON.stringify(data), time }
}

export class RunRepository {
  private readonly manager: EntityManager
  constructor(manager: EntityManager) { this.manager = manager }
  private get runs() { return this.manager.getRepository(RunEntity) }
  private get events() { return this.manager.getRepository(RunEventEntity) }

  find(id: string) { return this.runs.findOneBy({ id }) }
  findByRequest(sessionId: string, requestId: string) { return this.runs.findOneBy({ session_id: sessionId, request_id: requestId }) }

  async create(run: { id: string; sessionId: string; requestId: string; input: string; model?: RunModel }, time = Date.now()): Promise<void> {
    await this.runs.insert({ id: run.id, session_id: run.sessionId, request_id: run.requestId, input: run.input,
      model: run.model ? JSON.stringify(run.model) : null, status: 'queued', error: null, event_sequence: 0,
      owner_token: null, active_session: null, created_at: time, updated_at: time })
  }

  /** Newest first. */
  async listBySession(sessionId: string, limit = 50): Promise<RunSnapshot[]> {
    return (await this.runs.find({ where: { session_id: sessionId }, order: { created_at: 'DESC', id: 'DESC' }, take: limit })).map(toSnapshot)
  }

  /** A queued or running run already claims the session. */
  hasActive(sessionId: string): Promise<boolean> {
    return this.runs.existsBy({ session_id: sessionId, status: In(['queued', 'running']) })
  }

  /** Replay metadata plus one page of events, without reading the run's input. */
  async observe(id: string, after: number) {
    const run = await this.runs.findOne({ where: { id }, select: { id: true, status: true, event_sequence: true } })
    if (!run) return undefined
    const events = after < run.event_sequence ? await this.eventsAfter(id, after) : []
    return { status: run.status, lastEventSeq: run.event_sequence, events }
  }

  /** Another run of the same session currently holds the session. */
  hasOtherRunning(id: string, sessionId: string): Promise<boolean> {
    return this.runs.existsBy({ session_id: sessionId, status: 'running', id: Not(id) })
  }

  async start(id: string, token: string): Promise<void> {
    const row = await this.runs.findOneByOrFail({ id })
    const result = await this.runs.update({ id, status: 'queued' }, {
      status: 'running', owner_token: token, active_session: row.session_id, updated_at: Date.now(),
    })
    if (result.affected !== 1) throw new RunOwnershipLostError(`Run ${id} has already started`)
  }

  /** Append events and optionally settle, only while this execution still owns the run. */
  async commitOwned(id: string, token: string, events: TimedEvent[], settle?: { status: Exclude<RunStatus, 'queued' | 'running'>; error: string | null }): Promise<void> {
    const row = await this.runs.findOneByOrFail({ id })
    const result = await this.runs.update({ id, owner_token: token, status: 'running' }, {
      event_sequence: row.event_sequence + events.length, updated_at: Date.now(),
      ...(settle ? { status: settle.status, error: settle.error, active_session: null } : {}),
    })
    if (result.affected !== 1) throw new RunOwnershipLostError(`Run ${id} is no longer owned by this execution`)
    await this.insertEvents(id, row.event_sequence, events)
  }

  /** Settle a queued or running run as failed without ownership (redelivery after a crash, delivery failure). */
  async failUnfinished(id: string, error: string): Promise<void> {
    const row = await this.runs.findOneByOrFail({ id })
    if (row.status !== 'queued' && row.status !== 'running') return
    const result = await this.runs.update({ id, status: In(['queued', 'running']) }, {
      status: 'failed', error, owner_token: null, active_session: null, event_sequence: row.event_sequence + 1, updated_at: Date.now(),
    })
    if (result.affected === 1) await this.insertEvents(id, row.event_sequence, [{ event: { type: 'run.failed', error }, time: Date.now() }])
  }

  /** Replay page for SSE resumption. */
  async eventsAfter(id: string, after: number, limit = 200): Promise<RunEvent[]> {
    const rows = await this.events.find({ where: { run_id: id, sequence: MoreThan(after) }, order: { sequence: 'ASC' }, take: limit })
    return rows.map(row => ({ runId: id, sequence: row.sequence, time: row.time, event: { type: row.type, ...JSON.parse(row.data) } as RunEventPayload }))
  }

  private async insertEvents(id: string, base: number, events: TimedEvent[]): Promise<void> {
    // Bounded chunks stay below SQLite's parameter limit for large batches.
    for (let offset = 0; offset < events.length; offset += 100) {
      await this.events.insert(events.slice(offset, offset + 100).map((value, index) => ({
        run_id: id, sequence: base + offset + index + 1, ...serialize(value),
      })))
    }
  }
}

export type { RunRow }
