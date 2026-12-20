import { EntitySchema, type EntitySchemaColumnOptions } from 'typeorm'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
import type { ModelSelection, RunStatus } from '@dsh-cloud/contracts'
import { resourceEntities } from './resource-entities.ts'
import { workspaceEntities } from './workspace-entities.ts'
import { agentEntities } from './platform-entities.ts'

const id: EntitySchemaColumnOptions = { type: 'varchar', length: 64, primary: true }
const ref: EntitySchemaColumnOptions = { type: 'varchar', length: 128 }
const integer: EntitySchemaColumnOptions = { type: 'integer', default: 0 }
const time: EntitySchemaColumnOptions = { type: 'bigint', transformer: { to: (v: number) => v, from: (v: string | number | null) => v === null ? null : Number(v) } }

export interface RunRow {
  id: string
  agent_id: string
  agent_version_id: string
  session_id: string
  request_id: string | null
  input: string
  model: ModelSelection | null
  context: string | null
  cancel_requested: boolean
  started_at: number | null
  finished_at: number | null
  status: RunStatus
  error: string | null
  event_sequence: number
  session_seq_start: number | null
  session_seq_end: number | null
  has_issue: boolean
  owner_token: string | null
  /** Claimed at submission, released after execution and disposal. */
  active_session: string | null
  created_at: number
  updated_at: number
}
export interface RunEventRow { run_id: string; sequence: number; type: string; data: string; time: number }
export interface OutboxRow { run_id: string; created_at: number }

export const RunEntity = new EntitySchema<RunRow>({ name: 'Run', tableName: 'runs', columns: {
  id, agent_id: ref, agent_version_id: ref, session_id: ref, request_id: { ...ref, nullable: true }, input: { type: 'text' }, context: { type: 'text', nullable: true },
  model: { type: 'simple-json', nullable: true },
  cancel_requested: { type: 'boolean', default: false }, started_at: { ...time, nullable: true }, finished_at: { ...time, nullable: true },
  status: { type: 'varchar', length: 16 }, error: { type: 'text', nullable: true }, event_sequence: integer,
  session_seq_start: { type: 'integer', nullable: true }, session_seq_end: { type: 'integer', nullable: true },
  has_issue: { type: 'boolean', default: false },
  owner_token: { type: 'varchar', length: 64, nullable: true }, active_session: { ...ref, nullable: true, unique: true },
  created_at: time, updated_at: time,
}, uniques: [{ columns: ['session_id', 'request_id'] }], indices: [
  { columns: ['session_id', 'status'] }, { columns: ['agent_id', 'status'] }, { columns: ['agent_id', 'session_id', 'created_at'] },
] })

export const RunEventEntity = new EntitySchema<RunEventRow>({ name: 'RunEvent', tableName: 'run_events', columns: {
  run_id: id, sequence: { ...integer, primary: true }, type: { type: 'varchar', length: 32 }, data: { type: 'text' }, time,
}, foreignKeys: [{ target: 'Run', columnNames: ['run_id'], referencedColumnNames: ['id'] }] })

export const OutboxEntity = new EntitySchema<OutboxRow>({ name: 'Outbox', tableName: 'run_outbox', columns: { run_id: id, created_at: time },
  foreignKeys: [{ target: 'Run', columnNames: ['run_id'], referencedColumnNames: ['id'] }] })

export function platformEntities(config: DatabaseConfig): EntitySchema[] {
  return [...workspaceEntities, ...agentEntities, ...resourceEntities, RunEntity, RunEventEntity, OutboxEntity].map(entity => new EntitySchema({ ...entity.options, columns: Object.fromEntries(Object.entries(entity.options.columns).map(([name, column]) => [name,
    config.type === 'mysql' && column?.type === 'text' ? { ...column, type: 'longtext' } : column,
  ])) }))
}
