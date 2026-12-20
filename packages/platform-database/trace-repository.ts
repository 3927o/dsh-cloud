import type { RunStatus, SessionSummary } from '@dsh-cloud/contracts'
import type { EntityManager } from '@dsh-cloud/database-client'

interface SessionResult {
  id: string
  created_at: string
  last_active_at: string
  run_count: string
  has_issue: number
  first_input: string | null
  run_id: string | null
  status: RunStatus
  agent_version_id: string
  model: string | null
}

export async function sessionSummaries(m: EntityManager, agentId: string, search: string, onlyIssues: boolean,
  offset: number, limit: number): Promise<SessionSummary[]> {
  // Rank only the index fields, then read the first input and latest model once per session.
  const rows = await m.sql<SessionResult[]>`
    WITH ranked AS (
      SELECT session_id, id,
        ROW_NUMBER() OVER ordered AS ordinal, FIRST_VALUE(id) OVER ordered AS first_id,
        COUNT(*) OVER per_session AS run_count,
        MAX(GREATEST(created_at, COALESCE(finished_at, created_at))) OVER per_session AS last_active_at,
        MAX(CASE WHEN status = 'failed' OR has_issue THEN 1 ELSE 0 END) OVER per_session AS has_issue,
        MAX(CASE WHEN POSITION(LOWER(${search}) IN id) > 0 THEN 1 ELSE 0 END) OVER per_session AS matches_run
      FROM runs WHERE agent_id = ${agentId}
      WINDOW per_session AS (PARTITION BY session_id), ordered AS (per_session ORDER BY created_at, id)
    )
    SELECT s.id, s.created_at, COALESCE(r.last_active_at, s.created_at) AS last_active_at,
      COALESCE(r.run_count, 0) AS run_count, COALESCE(r.has_issue, 0) AS has_issue,
      LEFT(initial.input, 160) AS first_input, r.id AS run_id, latest.status, latest.agent_version_id, latest.model
    FROM agent_sessions s
    LEFT JOIN ranked r ON r.session_id = s.id AND r.ordinal = r.run_count
    LEFT JOIN runs initial ON initial.id = r.first_id
    LEFT JOIN runs latest ON latest.id = r.id
    WHERE s.agent_id = ${agentId} AND (${onlyIssues ? 1 : 0} = 0 OR r.has_issue = 1)
      AND (${search} = '' OR r.matches_run = 1 OR POSITION(LOWER(${search}) IN s.id) > 0
        OR POSITION(LOWER(${search}) IN LOWER(initial.input)) > 0)
    ORDER BY last_active_at DESC, s.id DESC LIMIT ${limit} OFFSET ${offset}
  `
  return rows.map(row => ({
    sessionId: row.id, createdAt: Number(row.created_at), lastActiveAt: Number(row.last_active_at),
    runCount: Number(row.run_count), hasIssue: Number(row.has_issue) === 1, firstInput: row.first_input,
    latestRun: row.run_id ? { id: row.run_id, status: row.status, agentVersionId: row.agent_version_id,
      model: row.model ? JSON.parse(row.model) : null } : null,
  }))
}
