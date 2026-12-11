import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

export const hashApiKey = (key: string): string => createHash('sha256').update(key).digest('hex')

export class SecretBox {
  readonly #key: Buffer
  constructor(key: string) {
    this.#key = Buffer.from(key, 'base64')
    if (this.#key.length !== 32) throw new Error('PLATFORM_MASTER_KEY must be a base64-encoded 32-byte key')
  }
  encrypt(value: unknown): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv)
    const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
  }
  decrypt<T>(value: string): T {
    const data = Buffer.from(value, 'base64')
    const cipher = createDecipheriv('aes-256-gcm', this.#key, data.subarray(0, 12))
    cipher.setAuthTag(data.subarray(12, 28))
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString()) as T
  }
}
