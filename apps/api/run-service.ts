/** Application transactions; independent of Redis and the Agent runtime. */
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { DatabaseAccess } from '@dsh-cloud/database-client'
import { OutboxRepository, RunRepository, toSnapshot } from '@dsh-cloud/database'
import type { RunAccepted, RunModel, RunRequest } from '@dsh-cloud/contracts'

/** Same `requestId` with a different body. */
export class SubmissionConflictError extends Error {}
/** The session already has a queued or running run. */
export class SessionBusyError extends Error {}

export class RunService {
  private readonly db: DatabaseAccess
  constructor(db: DatabaseAccess) { this.db = db }

  submit({ sessionId, requestId, input, model }: RunRequest): Promise<RunAccepted> {
    return this.db.transaction(async manager => {
      const runs = new RunRepository(manager)
      const existing = await runs.findByRequest(sessionId, requestId)
      if (existing) {
        const previous = existing.model ? JSON.parse(existing.model) as RunModel : undefined
        if (existing.input !== input || !isDeepStrictEqual(previous, model)) {
          throw new SubmissionConflictError('requestId already used with a different input or model')
        }
        return { runId: existing.id, sessionId, accepted: false }
      }
      // The Worker rejects a busy session too; refusing here gives the caller an immediate answer
      // and keeps two queued runs of one session from racing for execution order.
      if (await runs.hasActive(sessionId)) throw new SessionBusyError('SESSION_BUSY: this session already has a queued or running run')
      const id = randomUUID()
      await runs.create({ id, sessionId, requestId, input, model })
      await new OutboxRepository(manager).add(id)
      return { runId: id, sessionId, accepted: true }
    })
  }

  async getRun(runId: string) {
    const row = await this.db.read(manager => new RunRepository(manager).find(runId))
    return row ? toSnapshot(row) : undefined
  }

  listSessionRuns(sessionId: string) {
    return this.db.read(manager => new RunRepository(manager).listBySession(sessionId))
  }

  observe(runId: string, after: number) {
    return this.db.read(manager => new RunRepository(manager).observe(runId, after))
  }
}
