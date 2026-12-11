import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { RunEventPayload } from '@dsh-cloud/contracts'
import type { TimedEvent } from '@dsh-cloud/database'
import type { AgentRuntimeEvent } from './runtime/events.ts'

export function toRunEvent(input: AgentRuntimeEvent): RunEventPayload {
  if (input.type === 'assistant-stream') return { type: 'assistant.stream', data: input.frame }
  const event = input.event
  if ((event.type === 'assistant/message' || event.type === 'assistant/attempt') && 'stream' in event.data) {
    const { stream: _stream, ...data } = event.data as typeof event.data & { stream?: unknown }
    return { type: 'session.event', data: { ...event, data } }
  }
  return { type: 'session.event', data: event }
}

/** Coalesce adjacent deltas for the same content block; frame.index is a stream position, chunk.index is the block. */
export function appendEvent(buffer: TimedEvent[], event: RunEventPayload): boolean {
  const previous = buffer.at(-1)?.event
  if (event.type === 'assistant.stream' && previous?.type === 'assistant.stream') {
    const a = previous.data as AssistantStreamFrame
    const b = event.data as AssistantStreamFrame
    if (a.type === 'chunk' && b.type === 'chunk' && a.attemptId === b.attemptId && a.chunk.type === b.chunk.type
      && (a.chunk.type === 'text-delta' || a.chunk.type === 'reasoning-delta')
      && (b.chunk.type === 'text-delta' || b.chunk.type === 'reasoning-delta') && a.chunk.index === b.chunk.index) {
      previous.data = { ...b, chunk: { ...b.chunk, text: a.chunk.text + b.chunk.text } }
      return false
    }
  }
  buffer.push({ event, time: Date.now() })
  return true
}
