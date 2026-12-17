import type { DataSourceOptions, EntityManager, EntitySchema, QueryRunner } from 'typeorm'

export type ServerDatabaseConfig = { type: 'postgres' | 'mysql'; url: string; poolSize?: number }
export type DatabaseConfig = ServerDatabaseConfig | { type: 'sqlite'; path: string }

export interface DatabaseQuery {
  readonly type: DatabaseConfig['type']
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>
  execute(sql: string, params?: unknown[]): Promise<number>
}

interface Transactions<Tx> {
  read<T>(fn: (tx: Tx) => Promise<T>): Promise<T>
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>
}

interface Connection<Tx> extends Transactions<Tx> {
  readonly type: DatabaseConfig['type']
  readonly readonly: boolean
  query: DatabaseQuery['query']
}

export type DatabaseAccess = Transactions<EntityManager>
export type DatabaseConnection = Connection<DatabaseQuery>
export interface DatabaseClient extends Connection<EntityManager> {
  close(): Promise<void>
}
export interface DatabaseModels {
  entities: EntitySchema[]
  initialize: (runner: QueryRunner) => Promise<void>
}
export interface DatabaseOptions {
  models?: DatabaseModels
  readonly?: boolean
  probe?: boolean
}
export type DriverOptions = DataSourceOptions
export type { EntityManager, EntitySchema, QueryRunner } from 'typeorm'
