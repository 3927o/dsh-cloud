import { databaseConfig } from '@dsh-cloud/config'
import type { DatabaseConfig } from '@dsh-cloud/database-client'

/**
 * Resolve Knowledge Base database config from `KB_DATABASE_*`, falling back to `DATABASE_*`,
 * or return an explicit `DatabaseConfig` override as-is.
 */
export function kbConfig(override?: DatabaseConfig): DatabaseConfig {
  return override ?? databaseConfig('KB_')
}
