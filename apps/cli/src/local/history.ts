import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { buildForkSeed, buildSessionHeader, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { JsonlSessionPersistence } from '@deepseek-ai/dsh-session-persistence-jsonl'
import { isTerminalRun, type AgentExecution, type ModelSelection, type TraceHistory } from '@dsh-cloud/contracts'
import { PlatformError } from '@dsh-cloud/platform'
import { saveFile } from '../files.ts'
import type { LocalRuntime } from './host.ts'
import type { LocalRun, LocalTrace } from './protocol.ts'

type Notify = (type: string, value?: unknown) => void

export class History {
  private readonly ctx = new Context()
  private readonly storage: JsonlSessionPersistence
  private readonly dir: string
  private readonly sessions = new Map<string, LocalRun[]>()
  private readonly active = new Map<string, AbortController>()
  private readonly streaming = new Map<string, string>()

  constructor(dir: string) {
    this.storage = new JsonlSessionPersistence(this.ctx, { root: join(dir, 'sessions') })
    this.dir = join(dir, 'runs')
    mkdirSync(this.dir, { recursive: true })
    for (const file of readdirSync(this.dir)) {
      if (!file.endsWith('.json')) continue
      const runs: LocalRun[] = JSON.parse(readFileSync(join(this.dir, file), 'utf8'))
      const sessionId = file.slice(0, -5)
      this.sessions.set(sessionId, runs)
      const last = runs.at(-1)!
      if (!isTerminalRun(last.status)) {
        last.status = 'failed'
        last.error = '工作台在本轮结束前退出，未自动重新执行。'
        this.save(sessionId, runs)
      }
    }
  }

  private save(sessionId: string, runs: LocalRun[]) {
    saveFile(join(this.dir, sessionId + '.json'), JSON.stringify(runs))
  }

  list() {
    return Array.from(this.sessions, ([id, runs]) => ({
      id, input: runs[0].input.slice(0, 60), updatedAt: runs.at(-1)!.updatedAt, running: this.active.has(id),
    })).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  // Read inherited Run metadata from its source. Native event offsets in the copied prefix are unchanged.
  private lineage(sessionId: string) {
    let runs = this.sessions.get(sessionId) ?? []
    let source = runs[0]?.source
    while (source) {
      const { sessionId: parentId, runId } = source
      const parent = this.sessions.get(parentId)
      const cut = parent?.findIndex(run => run.id === runId)
      if (!parent || cut == null || cut < 0) throw new Error('找不到重跑来源记录。')
      runs = [...parent.slice(0, cut), ...runs]
      source = parent[0].source
    }
    return runs
  }

  private async read(sessionId: string): Promise<TraceHistory> {
    const id = SessionId(sessionId)
    if (!await this.storage.stat(id)) return { state: 'empty', header: null, events: [] }
    await using handle = await this.storage.open(id, 'read')
    const { events } = await handle.read()
    return { state: 'ok', header: handle.header, events: [...events] }
  }

  async trace(sessionId: string): Promise<LocalTrace> {
    return { ...await this.read(sessionId), sessionId, runs: this.lineage(sessionId), streaming: this.streaming.get(sessionId) }
  }

  cancel(sessionId: string) { this.active.get(sessionId)?.abort() }

  async rerun(host: LocalRuntime, request: { sessionId: string; runId: string; model?: ModelSelection },
    notify: Notify, accepted: (id: string) => void) {
    const parent = this.sessions.get(request.sessionId)?.at(-1)
    if (!parent || parent.id !== request.runId || !isTerminalRun(parent.status) || this.active.has(request.sessionId)) {
      throw new PlatformError(409, '只可重新执行已经结束的最新一轮，请刷新会话。')
    }
    const sessionId = randomUUID()
    const source = { sessionId: request.sessionId, runId: parent.id }
    // Repeated attempts inherit exactly the same prefix, excluding DSH's end-seed marker.
    if (parent.boundary) {
      const { events } = await this.read(source.sessionId)
      if (events.length < parent.boundary) throw new PlatformError(409, '原会话历史不完整，无法重新执行。')
      const endSeq = SessionLogOffset(parent.boundary)
      const seed = buildForkSeed(events, SessionSeq(endSeq - 1))
      const header = buildSessionHeader(SessionId(sessionId), { isSeeded: true })
      const handle = await this.storage.create(header, {
        inheritedEventCount: endSeq, parentSource: { sessionId: SessionId(source.sessionId), endSeq, events: seed },
      })
      await handle.close()
    }
    return this.run(host, {
      sessionId, input: parent.input, context: parent.context, model: request.model ?? parent.model ?? undefined,
    }, notify, { source, boundary: parent.boundary, accepted })
  }

  async run(host: LocalRuntime, request: Omit<AgentExecution, 'id'>, notify: Notify,
    fork?: { source: LocalRun['source']; boundary: number; accepted: (id: string) => void }) {
    const { sessionId, input, context, model } = request
    if (this.active.has(sessionId)) throw new PlatformError(409, '当前会话正在执行。')
    const controller = new AbortController()
    this.active.set(sessionId, controller)
    try {
      const runs = this.sessions.get(sessionId) ?? []
      const boundary = fork?.boundary ?? (await this.read(sessionId)).events.length
      const now = Date.now()
      const run: LocalRun = {
        id: randomUUID(), agentVersionId: host.id, input, context, boundary, source: fork?.source, model: model ?? null,
        createdAt: now, updatedAt: now, startedAt: now, finishedAt: null, requestId: null,
        status: 'running', error: null, seqStart: null, seqEnd: null,
      }
      const next = [...runs, run]
      this.save(sessionId, next)
      this.sessions.set(sessionId, next)
      notify('state')
      fork?.accepted(sessionId)
      try {
        run.status = await host.execute({ ...request, id: run.id }, controller.signal, message => {
          if (message.type === 'session') {
            run.seqStart ??= message.event.seq
            run.seqEnd = message.event.seq
            notify('event', { sessionId, runId: run.id, event: message.event })
          } else {
            const { frame } = message
            if (frame.type === 'start') this.streaming.set(sessionId, '')
            else if (frame.type === 'chunk' && frame.chunk.type === 'text-delta') {
              this.streaming.set(sessionId, (this.streaming.get(sessionId) ?? '') + frame.chunk.text)
            } else return
            notify('stream', { sessionId, runId: run.id, text: this.streaming.get(sessionId) })
          }
        })
      } catch (error) {
        run.status = controller.signal.aborted ? 'cancelled' : 'failed'
        if (run.status === 'failed') run.error = (error as Error).message
      }
      run.finishedAt = run.updatedAt = Date.now()
      this.save(sessionId, next)
      return { id: run.id }
    } finally {
      this.active.delete(sessionId)
      this.streaming.delete(sessionId)
      notify('state')
    }
  }

  async close() {
    for (const controller of this.active.values()) controller.abort()
    await this.ctx.fiber.dispose()
  }
}
