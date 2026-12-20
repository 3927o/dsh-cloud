import type { SessionPage, SessionQuery, SessionTrace } from '@dsh-cloud/contracts'
import type { DatabaseAccess } from '@dsh-cloud/database-client'
import { RunRepository, sessionSummaries } from '@dsh-cloud/platform-database'
import type { SessionHistory } from './sessions.ts'

export async function listSessions(db: DatabaseAccess, agentId: string,
  { q = '', hasIssue = false, page = 1, limit = 20 }: SessionQuery): Promise<SessionPage> {
  const rows = await db.read(m => sessionSummaries(m, agentId, q.trim(), hasIssue, (page - 1) * limit, limit + 1))
  return { sessions: rows.slice(0, limit), hasMore: rows.length > limit }
}

export async function sessionTrace(db: DatabaseAccess, history: SessionHistory, agentId: string, sessionId: string): Promise<SessionTrace> {
  const detail = await history.trace(agentId, sessionId)
  const rows = await db.read(m => new RunRepository(m).forSession(agentId, sessionId))
  const runs = rows.map(row => ({
    id: row.id, status: row.status, input: row.input, context: row.context && JSON.parse(row.context),
    agentVersionId: row.agent_version_id, requestId: row.request_id, model: row.model, error: row.error,
    createdAt: row.created_at, updatedAt: row.updated_at, startedAt: row.started_at, finishedAt: row.finished_at,
    seqStart: row.session_seq_start, seqEnd: row.session_seq_end,
  }))
  return { sessionId, runs, ...detail }
}
