import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'

const pending = new Map<string, unknown>()
const contexts = new WeakMap<Agent, unknown>()
const abandoned = new FinalizationRegistry<string>(id => pending.delete(id))

/** Context travels by message identity, never in DSH's durable inbox or model input. */
export function wrapRunInput(input: string, context?: unknown): UserMessage {
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: input }] })
  pending.set(message.id, context)
  abandoned.register(message, message.id)
  return message
}
export function getRunContext<T = unknown>(exec: { agent: Agent }): T | undefined {
  return contexts.get(exec.agent) as T | undefined
}
export const name = 'run-context'
export const inject = ['agents']
export function apply(ctx: Context): void {
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    if (!pending.has(message.id)) return
    contexts.set(agent, pending.get(message.id))
    pending.delete(message.id)
  })
}
