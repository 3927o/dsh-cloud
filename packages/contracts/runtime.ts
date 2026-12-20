import { z } from 'zod'
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { credentialRef, parseCredentialKey, type CredentialProvider, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { AgentExecution } from './index.ts'

export const preflightReport = z.object({
  ok: z.boolean(), error: z.string().optional(), versions: z.record(z.string(), z.string()).optional(),
  logs: z.array(z.object({ level: z.enum(['warn', 'error']), message: z.string() })),
})
export type PreflightReport = z.infer<typeof preflightReport>

export type { AssistantStreamFrame }
export type AgentRuntimeEvent = { type: 'session'; event: SessionEvent }
  | { type: 'assistant-stream'; frame: AssistantStreamFrame }

export interface AgentExecutor {
  execute(run: AgentExecution, signal: AbortSignal, onEvent: (event: AgentRuntimeEvent) => void): Promise<'completed' | 'cancelled'>
}

export type CredentialAccess = Pick<CredentialProvider, 'resolve' | 'readRecord' | 'listRecords' | 'modifyRecord' | 'deleteRecord'>
export type MutateRecord = Parameters<CredentialAccess['modifyRecord']>[1]

const key = z.string().max(160).transform(parseCredentialKey)
const request = z.discriminatedUnion('method', [
  z.object({ method: z.literal('resolve'), ref: z.string().max(160).transform(credentialRef) }),
  z.object({ method: z.literal('listRecords') }),
  z.object({ method: z.enum(['readRecord', 'modifyRecord', 'deleteRecord']), key }),
])
export type CredentialRequest = z.infer<typeof request>

const record = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('grant'), payload: z.unknown() }),
  z.object({ kind: z.literal('api-key'), key: z.string().optional(), env: z.record(z.string(), z.string()).optional() }),
])

// Validate the fields indexed by the Worker without stripping native DSH data.
const toolResult = z.object({ message: z.object({ isError: z.boolean().optional() }) })
const sessionEvent = z.looseObject({ type: z.string(), seq: z.int32().nonnegative(), data: z.unknown() })
  .refine(event => event.type !== 'tool/result' || toolResult.safeParse(event.data).success)

// Only the Worker can emit Run lifecycle events.
const event = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session'), event: sessionEvent }),
  z.object({ type: z.literal('assistant-stream'), frame: z.looseObject({
    type: z.enum(['start', 'chunk', 'end']), attemptId: z.string(),
    chunk: z.looseObject({ type: z.string() }).optional(),
  }).refine(frame => frame.type !== 'chunk' || !!frame.chunk) }),
]).transform(value => value as AgentRuntimeEvent)

const id = z.int().positive()
const runId = z.string()
export const runtimeMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }),
  z.object({ type: z.literal('run.event'), runId, event }),
  z.object({ type: z.literal('run.end'), runId, status: z.enum(['completed', 'cancelled']) }),
  z.object({ type: z.literal('run.error'), runId, error: z.string() }),
  z.object({ type: z.literal('credentials.request'), id, request }),
  z.object({ type: z.literal('credentials.changed'), id, record: record.optional(), aborted: z.boolean().optional() }),
])
export type RuntimeMessage = z.infer<typeof runtimeMessage>
export type WorkerMessage =
  | { type: 'run.start'; run: AgentExecution }
  | { type: 'run.cancel'; runId: string }
  | { type: 'credentials.mutate'; id: number; current?: CredentialRecord }
  | { type: 'credentials.result'; id: number; value?: unknown; error?: string }
