/**
 * Worker-owned DSH lifecycle for one uploaded Agent profile.
 *
 * Changed from ghost's AgentCore: the plugin tree is the profile's own yml instead of a
 * hard-coded `cordis-core.yml`, and the database plus session persistence are mounted by the
 * host in `prepare`, so the profile never names them and runs unchanged under a local boot script.
 */
import { join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentHandle, AgentRegistry } from '@deepseek-ai/dsh-agent'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import { boot } from '@deepseek-ai/dsh-app-boot'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, snapshotSessionEvent, type SessionEvent, type SessionStore } from '@deepseek-ai/dsh-session'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
import type { AgentExecution, RunModel } from '@dsh-cloud/contracts'
import * as DatabasePg from '../plugins/database-provider-pg/index.ts'
import * as DatabaseMysql from '../plugins/database-provider-mysql/index.ts'
import * as DatabaseSqlite from '../plugins/database-provider-sqlite/index.ts'
import DatabaseSessionPersistence from '../plugins/session-persistence-database/index.ts'
import type { AgentExecutor, AgentRuntimeEvent } from './events.ts'

export const PROFILE_ENTRY = 'agent.yml'

export interface AgentRuntimeConfig {
  /** Profile directory: package.json, installed node_modules and the entry yml. */
  profileDir: string
  /** Entry file inside the profile directory. */
  entry?: string
  /** Where DSH sessions are stored. */
  sessionDatabase: DatabaseConfig
}

function databaseProvider(config: DatabaseConfig) {
  return config.type === 'postgres' ? DatabasePg : config.type === 'mysql' ? DatabaseMysql : DatabaseSqlite
}

export class AgentRuntime implements AgentExecutor {
  private ctx!: Context
  private agents!: AgentRegistry
  private sessions!: SessionStore
  private persistence!: SessionPersistence
  private readonly config: AgentRuntimeConfig

  constructor(config: AgentRuntimeConfig) { this.config = config }

  get context(): Context { return this.ctx }

  async init(): Promise<void> {
    const entry = resolve(this.config.profileDir, this.config.entry ?? PROFILE_ENTRY)
    if (!existsSync(entry)) throw new Error(`Profile entry not found: ${entry}`)
    if (!existsSync(join(this.config.profileDir, 'node_modules'))) {
      throw new Error(`Profile dependencies are not installed: ${this.config.profileDir}`)
    }
    const database = this.config.sessionDatabase
    // Relative and bare plugin names in the yml resolve beside the profile, i.e. from its own node_modules.
    this.ctx = await boot('dsh-cloud-worker', entry, [], async host => {
      await host.plugin(databaseProvider(database), database)
      await host.plugin(DatabaseSessionPersistence)
    })
    const agents = this.ctx.get('agents')
    const sessions = this.ctx.get('sessions')
    const persistence = this.ctx.get('sessionPersistence')
    if (!agents || !sessions || !persistence) throw new Error('Profile does not provide the agent, session and loop services')
    if (!(persistence instanceof DatabaseSessionPersistence)) {
      throw new Error('Profile must not mount its own session persistence; the platform provides it')
    }
    this.agents = agents
    this.sessions = sessions
    this.persistence = persistence
  }

  /** Explicit run model, else the profile's `agent-default-model` if mounted, else the session decides. */
  private defaultOptions(model: RunModel | undefined) {
    if (model) return { ...model }
    const fallback = this.ctx.get('agentDefaultModel') as { currentSelection(): RunModel } | undefined
    return fallback ? { ...fallback.currentSelection() } : undefined
  }

  async execute(run: AgentExecution, signal: AbortSignal, onEvent: (event: AgentRuntimeEvent) => void): Promise<void> {
    signal.throwIfAborted()
    const id = SessionId(run.sessionId)
    const persisted = await this.persistence.stat(id)
    const handle: AgentHandle = persisted
      ? await this.agents.resume({ resumeSessionId: id })
      : await this.agents.create({ sessionId: id, agentOptions: this.defaultOptions(run.model) as never })
    const agent = handle.agent
    const cancel = () => agent.cancel({ kind: 'hook', reason: 'Worker execution cancelled' })
    signal.addEventListener('abort', cancel, { once: true })
    let turnEnd: Extract<SessionEvent, { type: 'turn/end' }> | undefined
    const removeEvent = this.ctx.on('session/event', (session, event) => {
      if (session !== agent.session) return
      if (event.type === 'turn/end') turnEnd = event
      onEvent({ type: 'session', event: snapshotSessionEvent(event) })
    })
    const removeStream = this.ctx.on('agent/assistant-stream', ({ agent: source, frame }) => {
      if (source !== agent) return
      onEvent({ type: 'assistant-stream', frame: structuredClone(frame) })
    })
    try {
      signal.throwIfAborted()
      await agent.whenIdle()
      signal.throwIfAborted()
      // A resumed session keeps its sticky selection unless this run asks for another model.
      if (persisted && run.model) agent.model.select({ ...run.model } as never)
      agent.followup(createUserMessage({ content: [{ type: 'text', text: run.input }], source: { kind: 'user' } }))
      await this.sessions.flush(agent.session)
      await agent.whenIdle()
      await this.sessions.flush(agent.session)
      signal.throwIfAborted()
      if (turnEnd?.data.reason.kind !== 'completed') {
        throw new Error(`Agent turn did not complete: ${turnEnd?.data.reason.kind ?? 'missing turn/end'}`)
      }
    } finally {
      signal.removeEventListener('abort', cancel)
      removeEvent()
      removeStream()
      // Release the DSH writer before another Worker can claim this session's next run.
      await handle.dispose()
    }
  }

  async dispose(): Promise<void> { await this.ctx?.fiber.dispose() }
}
