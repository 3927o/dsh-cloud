import type {} from '@deepseek-ai/dsh-agent/types'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { protocols, providerPattern, reasoningLevels, type ModelProvider, type ModelSelection, type SessionTrace, type TraceRun } from './index.ts'

const id = z.string().regex(new RegExp(providerPattern))
const model = z.string().max(256).regex(/^\S+$/)
const selection = z.object({ provider: id, model })
const name = z.string().trim().min(1).max(128)
const tokens = z.number().int().positive()
const slot = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const ref = z.string().max(160).regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
const database = z.object({ type: z.enum(['postgres', 'mysql']), url: z.string().optional(),
  readonly: z.boolean(), poolSize: z.int32().positive().optional() })
const provider = z.object({
  name, protocol: z.enum(protocols), baseURL: z.string(), previousBaseURL: z.string().optional(), apiKey: z.string().min(1).optional(),
  models: z.array(z.object({ id: model, name: name.optional(), contextWindow: tokens.optional(), maxTokens: tokens.optional(),
    input: z.array(z.enum(['text','image'])).nonempty().optional(), reasoningEfforts: z.array(z.enum(reasoningLevels)).optional() })),
})
const change = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('provider'), id, value: provider.nullable() }),
  z.object({ kind: z.literal('default'), value: selection.nullable() }),
  z.object({ kind: z.literal('database'), slot, action: z.enum(['add', 'edit']), value: database }),
  z.object({ kind: z.literal('removeDatabase'), slot }),
  z.object({ kind: z.literal('probe'), slot, value: database }),
  z.object({ kind: z.literal('secret'), ref, value: z.string().min(1).nullable() }),
])

export const sessionRef = z.object({ sessionId: z.uuid() })
const runRef = sessionRef.extend({ runId: z.uuid() })
export const requests = {
  settings: change,
  run: sessionRef.extend({ input: z.string().trim().min(1), context: z.unknown().optional(), model: selection.optional() }),
  rerun: runRef.extend({ model: selection.optional() }),
  cancel: runRef,
  tool: z.object({ name: z.string().min(1), args: z.record(z.string(), z.unknown()) }),
}
export type WorkbenchInput = { [K in keyof typeof requests]: z.infer<typeof requests[K]> }
export type SettingsChange = WorkbenchInput['settings']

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
  source?: { sessionId: string; runId: string }
}
export interface LocalTrace extends SessionTrace {
  runs: LocalRun[]
}
export interface ToolReply { duration: number; result?: unknown; error?: string }

export type WorkbenchEvent =
  | { type: 'state'; sessionId?: string }
  | { type: 'event'; sessionId: string; runId: string; event: SessionTrace['events'][number] }
  | { type: 'stream'; sessionId: string; runId: string; delta: string; reset?: true }

export interface WorkbenchReply {
  settings: { ok: boolean; latencyMs?: number; error?: string }
  run: { id: string }
  rerun: { sessionId: string }
  cancel: { ok: true }
  tool: ToolReply
}
