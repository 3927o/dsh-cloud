import { resolve } from 'node:path'
import { format } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId, snapshotSessionEvent, type SessionEvent } from '@deepseek-ai/dsh-session'
import { bootProfile, wrapRunInput } from '@dsh-cloud/profile-base'
import type { AgentExecution } from '@dsh-cloud/contracts'
import type { AgentExecutor, AgentRuntimeEvent } from '@dsh-cloud/contracts/runtime'
import { mountModels } from '../plugins/models.ts'
import { auditHost, prepareHost, type HostConfig } from './host.ts'

export type AgentRuntimeConfig = HostConfig & {
  profileDir: string
  onLog?: (level: 'warn' | 'error', message: string) => void
}
export const RUNTIME_PACKAGE_JSON = resolve(import.meta.dirname, '../package.json')

export class AgentRuntime implements AgentExecutor {
  private ctx!: Context
  private models!: Awaited<ReturnType<typeof mountModels>>
  private readonly config: AgentRuntimeConfig
  constructor(config: AgentRuntimeConfig) { this.config = config }
  get context(): Context { return this.ctx }
  async init(): Promise<void> {
    this.ctx = await bootProfile(this.config.profileDir, {
      installAnchor: RUNTIME_PACKAGE_JSON,
      prepare: async ctx => {
        if (this.config.onLog) ctx.logger.exporter({ levels: { default: 2 }, export: record => {
          if (record.type === 'warn' || record.type === 'error') this.config.onLog!(record.type, format(...record.args))
        } })
        await prepareHost(ctx, this.config)
      },
    })
    try {
      await auditHost(this.ctx, this.config)
      this.models = await mountModels(this.ctx)
    } catch (error) { await this.dispose(); throw error }
  }
  async execute(run: AgentExecution, signal: AbortSignal, onEvent: (event: AgentRuntimeEvent) => void): Promise<'completed' | 'cancelled'> {
    signal.throwIfAborted()
    const id = SessionId(run.sessionId)
    const persisted = await this.ctx.sessionPersistence.stat(id)
    const agentOptions = await this.models.sync()
    const handle = persisted ? await this.ctx.agents.resume({ resumeSessionId: id, agentOptions, setup: (_ctx, agent) => {
      // DSH restores unconsumed input on resume; a platform run must never replay a previous run.
      agent.inbox.clear()
    } })
      : await this.ctx.agents.create({ sessionId: id, agentOptions })
    const agent = handle.agent
    const cancel = () => agent.cancel({ kind: 'hook', reason: 'Run cancelled' })
    signal.addEventListener('abort', cancel, { once: true })
    let turnEnd: Extract<SessionEvent, { type: 'turn/end' }> | undefined
    const removeEvent = this.ctx.on('session/event', (session, event) => {
      if (session !== agent.session) return
      if (event.type === 'turn/end') turnEnd = event
      onEvent({ type: 'session', event: snapshotSessionEvent(event) })
    })
    const removeStream = this.ctx.on('agent/assistant-stream', ({ agent: source, frame }) => {
      if (source === agent) onEvent({ type: 'assistant-stream', frame: structuredClone(frame) })
    })
    try {
      signal.throwIfAborted()
      await agent.whenIdle()
      signal.throwIfAborted()
      const target = run.model ?? agent.model.current()
      if (!target) throw new Error('请指定模型或为当前 Agent 设置默认模型。')
      await this.models.validate(target, signal)
      signal.throwIfAborted()
      if (run.model) agent.model.select(run.model)
      agent.followup(wrapRunInput(run.input, run.context))
      await this.ctx.sessions.flush(agent.session)
      await agent.whenIdle()
      await this.ctx.sessions.flush(agent.session)
      signal.throwIfAborted()
      const reason = turnEnd?.data.reason
      if (reason?.kind === 'completed') return 'completed'
      if (reason?.kind === 'aborted') return 'cancelled'
      if (reason?.kind === 'error') throw new Error(reason.error.message)
      throw new Error(`Agent turn failed: ${JSON.stringify(reason ?? 'missing turn/end')}`)
    } finally {
      signal.removeEventListener('abort', cancel)
      removeEvent(); removeStream()
      await handle.dispose()
    }
  }
  async dispose(): Promise<void> { await this.ctx?.fiber.dispose() }
}
