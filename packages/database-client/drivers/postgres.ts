import type { DriverOptions, ServerDatabaseConfig } from '../types.ts'
export function postgres(config: ServerDatabaseConfig): DriverOptions {
  return { type: 'postgres', url: config.url, poolSize: config.poolSize ?? 10 }
}
