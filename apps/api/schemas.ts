import { providerPattern } from '@dsh-cloud/contracts'

export const provider = { type: 'string', pattern: providerPattern }
export const model = { type: 'string', maxLength: 256, pattern: '^\\S+$' }
export const modelSelection = { type: 'object', additionalProperties: false, required: ['provider', 'model'], properties: { provider, model } }
