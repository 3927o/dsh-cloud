import type {} from '@deepseek-ai/cordis'

export interface DatabaseQuery {
  /** Native driver placeholders: $1 for PostgreSQL, ? for MySQL and SQLite. */
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>
}

export interface Database<Tx extends DatabaseQuery = DatabaseQuery> extends DatabaseQuery {
  readonly type: 'postgres' | 'mysql' | 'sqlite'
  readonly readonly: boolean
  read<T>(fn: (tx: Tx) => Promise<T>): Promise<T>
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>
}

export type DatabaseSlots = Record<string, { readonly?: boolean }>

declare module '@deepseek-ai/cordis' {
  interface Context { databases: { get<Tx extends DatabaseQuery = DatabaseQuery>(slot: string): Database<Tx> } }
}
