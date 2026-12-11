import 'reflect-metadata'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { DataSource, type DataSourceOptions } from 'typeorm'
import { kbEntities } from './entities.ts'
import { initializeKbSchema } from './schema.ts'

export type DatabaseConfig =
  | { type: 'sqlite'; path: string }
  | { type: 'postgres' | 'mysql'; url: string; poolSize?: number }

const profileDir = resolve(import.meta.dirname, '..')

export function loadEnvironment() {
  const file = resolve(import.meta.dirname, '.env')
  if (existsSync(file)) process.loadEnvFile(file)
}

export function kbConfig(): DatabaseConfig {
  const type = process.env.KB_DATABASE_TYPE || 'sqlite'
  if (type === 'sqlite') return { type, path: resolve(profileDir, process.env.KB_DATABASE_PATH || 'data/kb.sqlite') }
  if (type !== 'postgres' && type !== 'mysql') throw new Error(`Unsupported KB database type: ${type}`)
  const url = process.env.KB_DATABASE_URL
  if (!url) throw new Error(`KB_DATABASE_URL is required for ${type}`)
  return { type, url, poolSize: Number(process.env.KB_DATABASE_POOL_SIZE || 5) }
}

/** Maintenance is sequential and owns its connection; runtime pools belong to the platform. */
export async function openKbDatabase(config = kbConfig()) {
  if (config.type === 'sqlite' && config.path !== ':memory:') await mkdir(dirname(config.path), { recursive: true })
  const options: DataSourceOptions = config.type === 'sqlite'
    ? { type: 'better-sqlite3', database: config.path, timeout: 5000 }
    : { type: config.type, url: config.url, poolSize: config.poolSize ?? 5,
        ...(config.type === 'mysql' ? { charset: 'utf8mb4', supportBigNumbers: true, bigNumberStrings: true } : {}) }
  const entities = kbEntities(config)
  const db = new DataSource({ ...options, entities, synchronize: false })
  try {
    await db.initialize()
    if (config.type === 'sqlite') await db.query('PRAGMA journal_mode = WAL')
    const runner = db.createQueryRunner()
    try { await initializeKbSchema(runner, entities) } finally { await runner.release() }
    return { config, db }
  } catch (error) {
    if (db.isInitialized) await db.destroy()
    throw error
  }
}
