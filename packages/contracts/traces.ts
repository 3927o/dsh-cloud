import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session/types'
import type { RunSnapshot } from './index.ts'

export interface SessionQuery {
  q?: string
  hasIssue?: boolean
  page?: number
  limit?: number
}

export interface SessionSummary {
  sessionId: string
  createdAt: number
  lastActiveAt: number
  runCount: number
  firstInput: string | null
  latestRun: Pick<RunSnapshot, 'id' | 'status' | 'agentVersionId' | 'model'> | null
  hasIssue: boolean
}

export interface SessionPage { sessions: SessionSummary[]; hasMore: boolean }

export interface TraceRun extends Omit<RunSnapshot, 'agentId' | 'sessionId' | 'lastEventSeq'> {
  requestId: string | null
  context: unknown
  seqStart: number | null
  seqEnd: number | null
}

export interface TraceHistory {
  state: 'ok' | 'empty' | 'not_configured' | 'unavailable'
  header: SessionHeader | null
  events: SessionEvent[]
}

export interface SessionTrace extends TraceHistory {
  sessionId: string
  runs: TraceRun[]
}
