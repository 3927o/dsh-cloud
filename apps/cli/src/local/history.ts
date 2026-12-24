import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { buildForkSeed, buildSessionHeader, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { JsonlSessionPersistence } from '@deepseek-ai/dsh-session-persistence-jsonl'
import { isTerminalRun, type TerminalRunStatus, type TraceHistory } from '@dsh-cloud/contracts'
import type { LocalRun, LocalTrace, WorkbenchInput } from '@dsh-cloud/contracts/workbench'
import { PlatformError } from '@dsh-cloud/platform'
import { saveFile } from '../files.ts'

type StoredRun = Omit<LocalRun, 'seqStart' | 'seqEnd'> & { boundary: number }
type Submission = WorkbenchInput['run' | 'rerun']

export class History {
  private readonly ctx = new Context()
  private readonly storage: JsonlSessionPersistence
  private readonly dir: string
  private readonly sessions = new Map<string, StoredRun[]>()

  constructor(dir: string) {
    this.storage = new JsonlSessionPersistence(this.ctx, { root: join(dir, 'sessions') })
    this.dir = join(dir, 'runs')
    mkdirSync(this.dir, { recursive: true })
    for (const file of readdirSync(this.dir)) {
      if (!file.endsWith('.json')) continue
      const runs: StoredRun[] = JSON.parse(readFileSync(join(this.dir, file), 'utf8'))
      const sessionId = file.slice(0, -5)
      this.sessions.set(sessionId, runs)
      const last = runs.at(-1)!
      if (!isTerminalRun(last.status)) {
        last.status = 'failed'
        last.error = '工作台异常退出，工具可能已执行。请在重跑前核对操作结果。'
        this.save(sessionId, runs)
      }
    }
  }

  private save(sessionId: string, runs: StoredRun[]) {
    saveFile(join(this.dir, sessionId + '.json'), JSON.stringify(runs))
    this.sessions.set(sessionId, runs)
  }

  list() {
    return Array.from(this.sessions, ([id, runs]) => ({
      id, input: runs[0].input.slice(0, 60), updatedAt: runs.at(-1)!.updatedAt, running: runs.at(-1)!.status === 'running',
    })).sort((a, b) => b.updatedAt - a.updatedAt)
  }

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
    const history = await this.read(sessionId)
    const { events } = history
    // Only the native log knows how much survived a crash. Resume/fork may close
    // a previous open turn and append seed markers before this Run starts.
    const runs = this.lineage(sessionId).map(({ boundary, ...run }, i, all) => {
      const end = Math.min(all[i + 1]?.boundary ?? events.length, events.length)
      let start = boundary
      while (start < end && ['session/end-seed', 'tool/result', 'step/end', 'turn/end'].includes(events[start].type)) start++
      return { ...run, seqStart: start < end ? start : null, seqEnd: start < end ? end - 1 : null }
    })
    return { ...history, sessionId, runs }
  }

  private async fork(sessionId: string, request: WorkbenchInput['rerun']) {
    const parent = this.sessions.get(request.sessionId)?.at(-1)
    if (!parent || parent.id !== request.runId || !isTerminalRun(parent.status)) {
      throw new PlatformError(409, '只可重新执行已经结束的最新一轮，请刷新会话。')
    }
    const { input, context, boundary } = parent
    if (boundary) {
      const { events } = await this.read(request.sessionId)
      if (events.length < boundary) throw new PlatformError(409, '原会话历史不完整，无法重新执行。')
      const endSeq = SessionLogOffset(boundary)
      const seed = buildForkSeed(events, SessionSeq(endSeq - 1))
      const header = buildSessionHeader(SessionId(sessionId), { isSeeded: true })
      await using handle = await this.storage.create(header, {
        inheritedEventCount: endSeq, parentSource: { sessionId: SessionId(request.sessionId), endSeq, events: seed },
      })
    }
    return { input, context, boundary, model: request.model ?? parent.model,
      source: { sessionId: request.sessionId, runId: parent.id } }
  }

  async begin(sessionId: string, version: string, request: Submission) {
    const fields = 'runId' in request ? await this.fork(sessionId, request) : {
      input: request.input, context: request.context, model: request.model ?? null,
      boundary: (await this.read(sessionId)).events.length,
    }
    const now = Date.now()
    const run: StoredRun = {
      ...fields, id: randomUUID(), agentVersionId: version, status: 'running', error: null, requestId: null,
      createdAt: now, updatedAt: now, startedAt: now, finishedAt: null,
    }
    this.save(sessionId, [...(this.sessions.get(sessionId) ?? []), run])
    return { sessionId, id: run.id, input: run.input, context: run.context, model: run.model ?? undefined }
  }

  finish(sessionId: string, status: TerminalRunStatus, error: string | null) {
    const runs = this.sessions.get(sessionId)!
    const now = Date.now()
    const last = { ...runs.at(-1)!, status, error, updatedAt: now, finishedAt: now }
    this.save(sessionId, [...runs.slice(0, -1), last])
  }

  async [Symbol.asyncDispose]() { await this.ctx.fiber.dispose() }
}
