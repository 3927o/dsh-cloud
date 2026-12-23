import type {} from '@deepseek-ai/dsh-agent/types'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import type { ModelProvider, ModelSelection, SessionTrace, TraceRun } from '@dsh-cloud/contracts'

export interface Inventory {
  plugins: { id: string; name: string; disabled: boolean; dependencies: string[] }[]
  tools: ToolSchema[]
}
export interface LocalState extends Inventory {
  project: string
  status: 'loading' | 'pending' | 'ready' | 'error'
  error?: string
  logs: string[]
  settings: {
    providers: ModelProvider[]
    defaultModel: ModelSelection | null
    databases: { slot: string; type: string; readonly: boolean; poolSize: number; target: string }[]
    secrets: string[]
  }
  sessions: { id: string; input: string; updatedAt: number; running: boolean }[]
}
export interface LocalRun extends TraceRun {
  boundary: number
  source?: { sessionId: string; runId: string }
}
export interface LocalTrace extends SessionTrace {
  runs: LocalRun[]
  streaming?: string
}
export interface ToolReply { duration: number; result?: unknown; error?: string }
