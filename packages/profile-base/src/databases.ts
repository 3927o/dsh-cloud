import type {} from '@deepseek-ai/cordis'

export interface BusinessDatabase {
  readonly type: 'sqlite' | 'postgres' | 'mysql'
  readonly readonly: boolean
  /** Native driver placeholders: $1 for PostgreSQL, ? for MySQL/SQLite. */
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>
  transaction<T>(fn: (tx: Pick<BusinessDatabase, 'query'>) => Promise<T>): Promise<T>
}

export type DatabaseSlots = Record<string, { readonly?: boolean }>

declare module '@deepseek-ai/cordis' {
  interface Context { databases: { get(slot: string): BusinessDatabase } }
}
