import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { lockAgent, requireSession, requireSessionDatabase, OutboxRepository, RunRepository, toSnapshot } from '@dsh-cloud/platform-database'
import type { DatabaseAccess } from '@dsh-cloud/database-client'
import { PlatformError } from '@dsh-cloud/platform'
import { isTerminalRun, type RunAccepted, type RunRequest } from '@dsh-cloud/contracts'

export class RunService {
  private readonly db: DatabaseAccess
  private readonly publishCancel: (id: string) => Promise<void>
  constructor(db: DatabaseAccess, publishCancel: (id: string) => Promise<void>) {
    this.db = db; this.publishCancel = publishCancel
  }
  submit(agentId: string, sessionId: string, { requestId, input, context, model }: RunRequest): Promise<RunAccepted> {
    return this.db.transaction(async manager => {
      const agent = await lockAgent(manager, agentId)
      await requireSession(manager, agentId, sessionId)
      const runs = new RunRepository(manager)
      const existing = requestId ? await runs.findByRequest(sessionId, requestId) : null
      if (existing) {
        if (existing.input !== input || !isDeepStrictEqual(existing.model, model ?? null)
          || !isDeepStrictEqual(JSON.parse(existing.context ?? 'null'), context ?? null)) {
          throw new PlatformError(409, 'REQUEST_CONFLICT: requestId has different input, context or model')
        }
        return { runId: existing.id }
      }
      await requireSessionDatabase(manager, agentId)
      if (!agent.active_version_id) throw new PlatformError(409, 'Agent has no active version')
      if (await runs.hasActive(sessionId)) throw new PlatformError(409, 'SESSION_BUSY')
      const id = randomUUID()
      await runs.create({ id, agentId, agentVersionId: agent.active_version_id, sessionId, requestId, input, context, model })
      await new OutboxRepository(manager).add(id)
      return { runId: id }
    })
  }
  async getRun(agentId: string, runId: string) {
    const row = await this.db.read(manager => new RunRepository(manager).find(runId))
    if (!row || row.agent_id !== agentId) throw new PlatformError(404, 'Run not found')
    return toSnapshot(row)
  }
  observe(runId: string, after: number) {
    return this.db.read(manager => new RunRepository(manager).observe(runId, after))
  }
  async cancel(agentId: string, runId: string) {
    await this.getRun(agentId, runId)
    const status = await this.db.transaction(manager => new RunRepository(manager).cancel(runId))
    if (status === 'running') await this.publishCancel(runId)
    return { runId, status }
  }
  async invoke(agentId: string, sessionId: string, input: RunRequest, signal: AbortSignal) {
    const { runId } = await this.submit(agentId, sessionId, input)
    while (true) {
      signal.throwIfAborted()
      const run = await this.getRun(agentId, runId)
      if (isTerminalRun(run.status)) return { runId, status: run.status,
        output: await this.db.read(m => new RunRepository(m).output(runId)), ...(run.error ? { error: run.error } : {}) }
      await delay(250, undefined, { signal })
    }
  }
}
