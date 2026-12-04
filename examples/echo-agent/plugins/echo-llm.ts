/** Keyless test adapter: replies with the last user text, streamed in two deltas. */
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'

class EchoAdapter extends LlmAdapter {
  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model }
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const last = [...options.messages].reverse().find(message => message.role === 'user')
    const text = last?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('') ?? ''
    const reply = `echo: ${text}`
    const half = Math.ceil(reply.length / 2)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: reply.slice(0, half) }
    yield { type: 'text-delta', index: 0, text: reply.slice(half) }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
    yield { type: 'usage', usage: { inputTokens: text.length, outputTokens: reply.length } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export const name = 'echo-llm'
export const inject = ['llm']

export function apply(ctx: Context): void {
  ctx.llm.registerAdapter(['echo'], new EchoAdapter())
}
