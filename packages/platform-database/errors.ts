import { PlatformError } from '@dsh-cloud/platform'

export function duplicate(error: unknown, message: string): never {
  const code = (error as { code?: string }).code
  if (code === '23505' || code === 'ER_DUP_ENTRY') throw new PlatformError(409, message)
  throw error
}
