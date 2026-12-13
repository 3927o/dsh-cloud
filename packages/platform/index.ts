export { SecretBox, hashApiKey } from './crypto.ts'
export * from './databases.ts'

export class PlatformError extends Error {
  readonly statusCode: number
  constructor(statusCode: number, message: string) { super(message); this.statusCode = statusCode }
}
