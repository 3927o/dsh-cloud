import type { ModelSelection } from './models.ts'
/** Platform protocol; DSH session/stream payloads retain their native shapes. */
export type RunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
export type TerminalRunStatus = Exclude<RunStatus, 'queued' | 'running'>
export const isTerminalRun = (status: RunStatus): status is TerminalRunStatus => !['queued', 'running'].includes(status)
export interface RunJob { runId: string }
export interface AgentExecution { id: string; sessionId: string; input: string; model?: ModelSelection; context?: unknown }
export interface RunRequest { input: string; model?: ModelSelection; context?: unknown; requestId?: string }
export interface RunAccepted { runId: string }
export type RunEventPayload =
  | { type: 'run.started'; data: { runId: string; sessionId: string; agentVersionId: string } }
  | { type: 'session.event' | 'assistant.stream'; data: unknown }
  | { type: 'run.completed' | 'run.failed' | 'run.cancelled'; data: { error?: string } }
export type RunEvent = RunEventPayload & { seq: number }
export type RunStreamEvent = RunEvent
export interface RunSnapshot {
  id: string; agentId: string; agentVersionId: string; sessionId: string; status: RunStatus
  input: string; model: ModelSelection | null; error: string | null; lastEventSeq: number; createdAt: number; updatedAt: number
  startedAt: number | null; finishedAt: number | null
}
export * from './models.ts'
export * from './workspaces.ts'
export * from './traces.ts'
