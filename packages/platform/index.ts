import { isDatabaseCredential } from './databases.ts'
import { DEFAULT_MODEL, isProviderKey } from './models.ts'

export * from './models.ts'
export function isManagedCredential(key: string) {
  return isDatabaseCredential(key) || isProviderKey(key) || key === DEFAULT_MODEL
}

export { SecretBox, hashApiKey } from './crypto.ts'
export * from './databases.ts'

export class PlatformError extends Error {
  readonly statusCode: number
  constructor(statusCode: number, message: string) { super(message); this.statusCode = statusCode }
}
