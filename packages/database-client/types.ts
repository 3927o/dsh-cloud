import type { DataSourceOptions, EntityManager, EntitySchema, QueryRunner } from 'typeorm'
import type { Database, DatabaseQuery } from '@dsh-cloud/profile-base'

export type ServerDatabaseConfig = { type: 'postgres' | 'mysql'; url: string; poolSize?: number }
export type DatabaseConfig = ServerDatabaseConfig | { type: 'sqlite'; path: string }

export type DatabaseAccess = Database<EntityManager>
export interface DatabaseClient<Tx extends DatabaseQuery = DatabaseQuery> extends Database<Tx> { close(): Promise<void> }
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
