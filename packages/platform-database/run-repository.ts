import { In, MoreThan } from 'typeorm'
import type { EntityManager } from '@dsh-cloud/database-client'
import { isTerminalRun, type RunRequest, type RunEvent, type RunEventPayload, type RunSnapshot, type TerminalRunStatus } from '@dsh-cloud/contracts'
import { RunEntity, RunEventEntity, type RunRow } from './entities.ts'

export class RunOwnershipLostError extends Error {}
export type TimedEvent = { event: RunEventPayload; time: number }
export interface SessionBatch { seqStart: number; seqEnd: number; hasIssue: boolean }
export function toSnapshot(row: RunRow): RunSnapshot {
  return { id: row.id, agentId: row.agent_id, agentVersionId: row.agent_version_id, sessionId: row.session_id,
    status: row.status, input: row.input, model: row.model, error: row.error, lastEventSeq: row.event_sequence,
    createdAt: row.created_at, updatedAt: row.updated_at, startedAt: row.started_at, finishedAt: row.finished_at }
}

export class RunRepository {
  private readonly manager: EntityManager
  constructor(manager: EntityManager) { this.manager = manager }
  private get runs() { return this.manager.getRepository(RunEntity) }
  private get events() { return this.manager.getRepository(RunEventEntity) }
  find(id: string) { return this.runs.findOneBy({ id }) }
  forSession(agentId: string, sessionId: string) {
    return this.runs.find({ where: { agent_id: agentId, session_id: sessionId }, order: { created_at: 'ASC', id: 'ASC' } })
  }
  findByRequest(sessionId: string, requestId: string) { return this.runs.findOneBy({ session_id: sessionId, request_id: requestId }) }
  async lock(id: string) {
    await this.runs.update({ id }, { updated_at: () => 'updated_at' })
    return this.find(id)
  }
  async create(run: RunRequest & { id: string; agentId: string; agentVersionId: string; sessionId: string }): Promise<void> {
    const now = Date.now()
    await this.runs.insert({ id: run.id, agent_id: run.agentId, agent_version_id: run.agentVersionId,
      session_id: run.sessionId, request_id: run.requestId ?? null, input: run.input, model: run.model ?? null, context: JSON.stringify(run.context ?? null),
      status: 'queued', error: null, event_sequence: 0, owner_token: null, active_session: run.sessionId,
      cancel_requested: false, started_at: null, finished_at: null, created_at: now, updated_at: now })
  }
  hasActive(sessionId: string) { return this.runs.existsBy({ active_session: sessionId }) }
  hasActiveForAgents(agentIds: string[]) { return this.runs.existsBy({ agent_id: In(agentIds), status: In(['queued', 'running']) }) }
  async observe(id: string, after: number) {
    const run = await this.find(id)
    if (!run) return undefined
    return { status: run.status, lastEventSeq: run.event_sequence, events: await this.eventsAfter(id, after) }
  }
  async start(id: string, token: string): Promise<void> {
    const result = await this.runs.update({ id, status: 'queued' }, { status: 'running', owner_token: token, started_at: Date.now(), updated_at: Date.now() })
    if (result.affected !== 1) throw new RunOwnershipLostError(`Run ${id} has already started`)
  }
  async commitOwned(id: string, token: string, events: TimedEvent[], batch: SessionBatch | undefined,
    settle?: { status: TerminalRunStatus; error: string | null }): Promise<void> {
    const row = await this.lock(id)
    if (!row || row.status !== 'running' || row.owner_token !== token) throw new RunOwnershipLostError(`Run ${id} ownership lost`)
    await this.runs.update({ id, owner_token: token, status: 'running' }, {
      event_sequence: row.event_sequence + events.length, updated_at: Date.now(),
      ...(batch && {
        session_seq_start: Math.min(row.session_seq_start ?? batch.seqStart, batch.seqStart),
        session_seq_end: Math.max(row.session_seq_end ?? batch.seqEnd, batch.seqEnd),
        has_issue: row.has_issue || batch.hasIssue,
      }),
      ...(settle ? { status: settle.status, error: settle.error, active_session: null, owner_token: null, finished_at: Date.now() } : {}),
    })
    await this.insertEvents(id, row.event_sequence, events)
  }
  failLocked(row: RunRow, error: string) { return this.settle(row, 'failed', error) }
  async cancel(id: string) {
    const row = await this.lock(id)
    if (!row || isTerminalRun(row.status)) return row?.status
    if (row.status === 'queued') { await this.settle(row, 'cancelled'); return 'cancelled' as const }
    await this.runs.update({ id, status: 'running' }, { cancel_requested: true })
    return 'running' as const
  }
  private async settle(row: RunRow, status: TerminalRunStatus, error?: string) {
    await this.runs.update({ id: row.id, status: In(['queued', 'running']) }, {
      status, error: error ?? null, owner_token: null, active_session: null,
      event_sequence: row.event_sequence + 1, finished_at: Date.now(), updated_at: Date.now(),
    })
    await this.insertEvents(row.id, row.event_sequence, [{ event: { type: `run.${status}`, data: error ? { error } : {} }, time: Date.now() }])
  }
  async eventsAfter(id: string, after: number, limit = 200): Promise<RunEvent[]> {
    const rows = await this.events.find({ where: { run_id: id, sequence: MoreThan(after) }, order: { sequence: 'ASC' }, take: limit })
    return rows.map(row => ({ seq: row.sequence, type: row.type, data: JSON.parse(row.data) } as RunEvent))
  }
  async output(id: string): Promise<string> {
    const rows = await this.events.find({ where: { run_id: id, type: 'session.event' }, order: { sequence: 'DESC' } })
    for (const row of rows) {
      const event = JSON.parse(row.data)
      if (event.type === 'assistant/message') return (event.data.message?.content ?? []).filter((b: { type: string }) => b.type === 'text').map((b: { text: string }) => b.text).join('')
    }
    return ''
  }
  private async insertEvents(id: string, base: number, events: TimedEvent[]) {
    for (let offset = 0; offset < events.length; offset += 100) {
      await this.events.insert(events.slice(offset, offset + 100).map(({ event, time }, i) => ({
        run_id: id, sequence: base + offset + i + 1, type: event.type, data: JSON.stringify(event.data), time,
      })))
    }
  }
}
export type { RunRow }
