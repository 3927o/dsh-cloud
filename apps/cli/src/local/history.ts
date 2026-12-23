import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { JsonlSessionPersistence } from '@deepseek-ai/dsh-session-persistence-jsonl'
import { isTerminalRun, type AgentExecution, type TraceRun } from '@dsh-cloud/contracts'
import { PlatformError } from '@dsh-cloud/platform'
import { saveFile } from './files.ts'
import type { LocalRuntime } from './host.ts'
import type { LocalTrace } from './protocol.ts'

export class History {
  private readonly ctx = new Context()
  private readonly reader: JsonlSessionPersistence
  private readonly dir: string
  private readonly sessions = new Map<string, TraceRun[]>()
  private readonly active = new Map<string, AbortController>()
  private readonly streaming = new Map<string, string>()

  constructor(dir: string) {
    this.reader = new JsonlSessionPersistence(this.ctx, { root: join(dir, 'sessions') })
    this.dir = join(dir, 'runs')
    mkdirSync(this.dir, { recursive: true })
    for (const file of readdirSync(this.dir)) {
      if (!file.endsWith('.json')) continue
      const runs: TraceRun[] = JSON.parse(readFileSync(join(this.dir, file), 'utf8'))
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

  private save(sessionId: string, runs: TraceRun[]) {
    saveFile(join(this.dir, sessionId + '.json'), JSON.stringify(runs))
  }

  list() {
    return Array.from(this.sessions, ([id, runs]) => ({
      id, input: runs[0].input.slice(0, 60), updatedAt: runs.at(-1)!.updatedAt, running: this.active.has(id),
    })).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async trace(sessionId: string): Promise<LocalTrace> {
    const runs = this.sessions.get(sessionId) ?? []
    const id = SessionId(sessionId)
    if (!await this.reader.stat(id)) return { sessionId, runs, state: 'empty', header: null, events: [] }
    await using handle = await this.reader.open(id, 'read')
    const { events } = await handle.read()
    return { sessionId, runs, state: 'ok', header: handle.header, events: [...events], streaming: this.streaming.get(sessionId) }
  }

  cancel(sessionId: string) { this.active.get(sessionId)?.abort() }

  async run(host: LocalRuntime, request: Omit<AgentExecution, 'id'>, notify: (type: string, value?: unknown) => void) {
    const { sessionId, input, context, model } = request
    if (this.active.has(sessionId)) throw new PlatformError(409, '当前会话正在执行。')
    const controller = new AbortController()
    this.active.set(sessionId, controller)
    try {
      const runs = this.sessions.get(sessionId) ?? []
      const now = Date.now()
      const run: TraceRun = {
        id: randomUUID(), agentVersionId: host.id, input, context: context ?? null, model: model ?? null,
        createdAt: now, updatedAt: now, startedAt: now, finishedAt: null, requestId: null,
        status: 'running', error: null, seqStart: null, seqEnd: null,
      }
      const next = [...runs, run]
      this.save(sessionId, next)
      this.sessions.set(sessionId, next)
      notify('state')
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
