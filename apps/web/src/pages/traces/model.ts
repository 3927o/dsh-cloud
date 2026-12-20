import { imageOffloadProjection } from '@deepseek-ai/dsh-compaction-image-offload/projection'
import { assembleAssistantStream, assistantStreamFirstTokenTime, expandAssistantStream } from '@deepseek-ai/dsh-llm/assistant-stream'
import type { FinishReason, Message, TokenUsage } from '@deepseek-ai/dsh-llm/types'
import { deriveEventMessage, foldSurface } from '@deepseek-ai/dsh-session/surface'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'

export type Settlement = SessionEvent<'assistant/message' | 'assistant/attempt'>
export interface OutputBlock {
  index: number
  kind: '推理' | '正文' | '工具参数'
  start: number
  end?: number
}

export interface Attempt {
  number: number
  start?: number
  first?: number
  header?: SessionEvent<'request/header'>
  context?: SessionEvent<'request/context'>
  newFrom: number
  blocks: OutputBlock[]
  content: Message['content']
  usage?: TokenUsage
  finish?: FinishReason
  streamError?: string
}

export function readAttempt(event: Settlement, input: Pick<Attempt, 'number' | 'start' | 'header' | 'context' | 'newFrom'>): Attempt {
  const { stream } = event.data
  const blocks = new Map<number, OutputBlock>()
  const content = event.type === 'assistant/message' ? event.data.message.content : []
  let usage = event.type === 'assistant/message' ? event.data.usage : undefined
  let finish: FinishReason | undefined
  try {
    for (const { chunk, time } of expandAssistantStream(stream)) {
      if (chunk.type === 'usage') usage = chunk.usage
      if (chunk.type === 'finish') finish = chunk.reason
      if (chunk.type !== 'reasoning-delta' && chunk.type !== 'text-delta' && chunk.type !== 'tool-call-delta') continue
      const block = blocks.get(chunk.index)
      if (block) block.end = time
      else {
        const kind = chunk.type === 'reasoning-delta' ? '推理' : chunk.type === 'text-delta' ? '正文' : '工具参数'
        blocks.set(chunk.index, { index: chunk.index, kind, start: time })
      }
    }
    return { ...input, first: assistantStreamFirstTokenTime(stream), blocks: [...blocks.values()], usage, finish,
      content: event.type === 'assistant/attempt' ? assembleAssistantStream(stream).blocks() : content }
  } catch (error) {
    return { ...input, blocks: [], content, usage, streamError: String(error) }
  }
}

// 只为正在查看的请求折叠历史。即使只显示一个 Run，输入也必须从会话开头还原。
export function modelRequest(events: SessionEvent[], before: number) {
  const prefix = events.slice(0, before)
  const { nodes, replacements, projectedMessages } = foldSurface(prefix, [imageOffloadProjection])
  const messages = nodes.flatMap(seq => {
    const message = deriveEventMessage(prefix[seq], projectedMessages)
    return message ? [{ seq, message }] : []
  })
  return { messages, replacements }
}
