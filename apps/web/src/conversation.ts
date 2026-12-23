import type { ModelSelection, RunEvent, RunStatus } from '@dsh-cloud/contracts'

interface Block { type: string; text?: string; name?: string; arguments?: string }
export interface Turn {
  id: string
  input: string
  text: string
  model?: ModelSelection
  tools: Block[]
  status: RunStatus
  started: number
  firstText?: number
  duration?: number
  error?: string
}
export interface Frame { event: RunEvent; elapsed: number; summary: string }

// SSE 中的文本增量用于实时展示，持久化的 assistant/message 是这一轮的最终内容。
export function consume(turn: Turn, event: RunEvent, elapsed: number): Frame {
  const { type, data } = event
  let summary = ''
  if (type === 'run.started') turn.status = 'running'
  else if (type === 'assistant.stream') {
    const frame = data as { type: string; chunk?: Block }
    summary = frame.chunk?.type ?? frame.type
    if (frame.type === 'start') turn.text = ''
    if (frame.chunk?.type === 'text-delta') {
      turn.firstText ??= elapsed
      turn.text += frame.chunk.text
    }
  } else if (type === 'session.event') {
    const item = data as { type: string; data: { header: { config: ModelSelection }; message: { content: Block[] } } }
    summary = item.type
    if (item.type === 'request/header') {
      const { provider, model } = item.data.header.config
      turn.model = { provider, model }
    }
    if (item.type === 'assistant/message') {
      const blocks = item.data.message.content
      turn.text = blocks.filter(b => b.type === 'text').map(b => b.text).join('')
      turn.tools = turn.tools.concat(blocks.filter(b => b.type === 'tool-call'))
    }
  } else {
    turn.status = type === 'run.completed' ? 'completed' : type === 'run.cancelled' ? 'cancelled' : 'failed'
    turn.duration = elapsed
    if (event.type === 'run.failed') turn.error = event.data.error
  }
  return { event, elapsed, summary }
}
