/** Platform run protocol. Session and stream payloads are DSH-native values, passed through unchanged. */

export type RunStatus = 'queued' | 'running' | 'completed' | 'failed'

export function isTerminalRun(status: RunStatus): boolean {
  return status === 'completed' || status === 'failed'
}

/** Optional per-run model route. Omitted: new sessions use the profile default, resumed sessions keep their selection. */
export interface RunModel {
  provider: string
  model: string
  reasoningEffort?: string
}

/** Redis carries identifiers; authoritative inputs and results remain in the business database. */
export interface RunJob { runId: string }

/** What the Worker hands to the Agent runtime for one run. */
export interface AgentExecution {
  id: string
  sessionId: string
  input: string
  model?: RunModel
}

/**
 * One persisted run event. `session.event` carries a DSH `SessionEvent`,
 * `assistant.stream` a DSH `AssistantStreamFrame`; the platform does not reshape either.
 */
export type RunEventPayload =
  | { type: 'run.started' }
  | { type: 'session.event'; data: unknown }
  | { type: 'assistant.stream'; data: unknown }
  | { type: 'run.completed' }
  | { type: 'run.failed'; error: string }

export interface RunEvent {
  runId: string
  sequence: number
  time: number
  event: RunEventPayload
}
