import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'count-characters'
export const inject = ['tools']

export function apply(ctx: Context) {
  ctx.tools.register(defineTool({
    name: 'count_characters',
    description: '按 Unicode 码点统计文本长度，包括空格和换行。',
    parameters: {
      text: { type: 'string', required: true, description: '要统计的原文' },
    },
    output: {
      schema: { type: 'integer' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute({ text }) {
      return [...text].length
    },
  }))
}
