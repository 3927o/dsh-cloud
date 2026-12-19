/** Platform deployment configuration (connections, profile location). Never read by Agent profiles. */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
export const rootDir = resolve(import.meta.dirname, '../..')
export function loadEnvironment(): void {
  const envFile = process.env.DSH_CLOUD_ENV_FILE ?? resolve(rootDir, '.env')
  if (envFile && existsSync(envFile)) process.loadEnvFile(envFile)
}
export function databaseConfig(): DatabaseConfig {
  const type = process.env.DATABASE_TYPE || 'postgres'
  if (type !== 'postgres' && type !== 'mysql') throw new Error(`Unsupported database type: ${type}`)
  const url = process.env.DATABASE_URL
  if (!url) throw new Error(`DATABASE_URL is required for ${type}`)
  const protocol = URL.parse(url)?.protocol
  if (type === 'postgres' ? protocol !== 'postgres:' && protocol !== 'postgresql:' : protocol !== 'mysql:') {
    throw new Error(`DATABASE_URL must match DATABASE_TYPE (${type})`)
  }
  return { type, url, poolSize: Number(process.env.DATABASE_POOL_SIZE || 10) }
}
export function redisConfig() {
  return { url: process.env.REDIS_URL || 'redis://127.0.0.1:6379', queueName: process.env.REDIS_QUEUE_NAME || 'dsh-cloud-runs' }
}
export function platformConfig() {
  const masterKey = process.env.PLATFORM_MASTER_KEY
  if (!masterKey) throw new Error('PLATFORM_MASTER_KEY is required')
  return { masterKey, adminKey: process.env.PLATFORM_ADMIN_KEY ?? '', artifactsDir: resolve(process.env.PROFILE_ARTIFACTS_DIR || resolve(rootDir, 'data/profiles')) }
}
