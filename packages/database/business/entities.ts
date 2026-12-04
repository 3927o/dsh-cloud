import { EntitySchema, type EntitySchemaColumnOptions } from 'typeorm'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
import type { RunStatus } from '@dsh-cloud/contracts'

const id: EntitySchemaColumnOptions = { type: 'varchar', length: 64, primary: true }
const ref: EntitySchemaColumnOptions = { type: 'varchar', length: 128 }
const integer: EntitySchemaColumnOptions = { type: 'integer', default: 0 }
const time: EntitySchemaColumnOptions = { type: 'bigint', transformer: { to: (v: number) => v, from: (v: string | number) => Number(v) } }

export interface RunRow {
  id: string
  session_id: string
  request_id: string
  input: string
  /** JSON-encoded `RunModel`, or null to keep the session's current selection. */
  model: string | null
  status: RunStatus
  error: string | null
  event_sequence: number
  owner_token: string | null
  /** Equals `session_id` while running, else null. The unique index admits one running run per session. */
  active_session: string | null
  created_at: number
  updated_at: number
}
export interface RunEventRow { run_id: string; sequence: number; type: string; data: string; time: number }
export interface OutboxRow { run_id: string; created_at: number }

export const RunEntity = new EntitySchema<RunRow>({ name: 'Run', tableName: 'runs', columns: {
  id, session_id: ref, request_id: ref, input: { type: 'text' }, model: { type: 'text', nullable: true },
  status: { type: 'varchar', length: 16 }, error: { type: 'text', nullable: true }, event_sequence: integer,
  owner_token: { type: 'varchar', length: 64, nullable: true }, active_session: { ...ref, nullable: true, unique: true },
  created_at: time, updated_at: time,
}, uniques: [{ columns: ['session_id', 'request_id'] }], indices: [{ columns: ['session_id', 'status'] }] })

export const RunEventEntity = new EntitySchema<RunEventRow>({ name: 'RunEvent', tableName: 'run_events', columns: {
  run_id: id, sequence: { ...integer, primary: true }, type: { type: 'varchar', length: 32 }, data: { type: 'text' }, time,
}, foreignKeys: [{ target: 'Run', columnNames: ['run_id'], referencedColumnNames: ['id'] }] })

export const OutboxEntity = new EntitySchema<OutboxRow>({ name: 'Outbox', tableName: 'run_outbox', columns: { run_id: id, created_at: time },
  foreignKeys: [{ target: 'Run', columnNames: ['run_id'], referencedColumnNames: ['id'] }] })

export function businessEntities(config: DatabaseConfig): EntitySchema[] {
  return [RunEntity, RunEventEntity, OutboxEntity].map(entity => new EntitySchema({ ...entity.options, columns: Object.fromEntries(Object.entries(entity.options.columns).map(([name, column]) => [name,
    config.type === 'mysql' && column?.type === 'text' ? { ...column, type: 'longtext' } : column,
  ])) }))
}
