import type {} from '@deepseek-ai/cordis'

export interface DatabaseQuery {
  readonly type: 'postgres' | 'mysql' | 'sqlite'
  /** Native driver placeholders: $1 for PostgreSQL, ? for MySQL and SQLite. */
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>
  /** Number of rows affected by a write. */
  execute(sql: string, params?: unknown[]): Promise<number>
}

export interface DatabaseConnection {
  query: DatabaseQuery['query']
  readonly type: 'postgres' | 'mysql' | 'sqlite'
  readonly readonly: boolean
  read<T>(fn: (tx: DatabaseQuery) => Promise<T>): Promise<T>
  transaction<T>(fn: (tx: DatabaseQuery) => Promise<T>): Promise<T>
}

export interface Database extends DatabaseConnection {
  /** Keep the same target across operations until release. */
  acquire(): Promise<DatabaseConnection & { release(): void }>
}

export type DatabaseSlots = Record<string, { readonly?: boolean }>

declare module '@deepseek-ai/cordis' {
  interface Context { databases: { get(slot: string): Database } }
}
