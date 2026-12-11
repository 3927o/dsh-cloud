import { EntitySchema, type EntitySchemaColumnOptions } from 'typeorm'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
import type { KbDocumentRow, KbSectionRow } from './types.ts'

const idCol: EntitySchemaColumnOptions = { type: 'varchar', length: 128, primary: true }
const refCol: EntitySchemaColumnOptions = { type: 'varchar', length: 128 }
const timeCol: EntitySchemaColumnOptions = {
  type: 'bigint',
  transformer: { to: (v: number) => v, from: (v: string | number) => Number(v) },
}

export const KbDocumentEntity = new EntitySchema<KbDocumentRow>({
  name: 'KbDocument',
  tableName: 'kb_documents',
  columns: {
    id: idCol,
    title: { type: 'varchar', length: 255 },
    source_type: { type: 'varchar', length: 32 },
    source_url: { type: 'text', nullable: true },
    owner: { type: 'varchar', length: 128, nullable: true },
    source_updated_at: { type: 'varchar', length: 64, nullable: true },
    status: { type: 'varchar', length: 16, default: 'active' },
    created_at: timeCol,
    updated_at: timeCol,
  },
  indices: [{ columns: ['status'] }],
})

export const KbSectionEntity = new EntitySchema<KbSectionRow>({
  name: 'KbSection',
  tableName: 'kb_sections',
  columns: {
    id: idCol,
    doc_id: refCol,
    source_location: { type: 'varchar', length: 255 },
    source_anchor_url: { type: 'text', nullable: true },
    original_quote: { type: 'text', nullable: true },
    heading: { type: 'varchar', length: 255 },
    content: { type: 'text' },
    sort_order: { type: 'integer', default: 0 },
    updated_at: timeCol,
  },
  indices: [{ columns: ['doc_id'] }, { columns: ['doc_id', 'sort_order'] }],
  foreignKeys: [
    {
      target: 'KbDocument',
      columnNames: ['doc_id'],
      referencedColumnNames: ['id'],
      onDelete: 'CASCADE',
    },
  ],
})

export function kbEntities(config: DatabaseConfig): EntitySchema[] {
  return [KbDocumentEntity, KbSectionEntity].map(
    entity =>
      new EntitySchema({
        ...entity.options,
        columns: Object.fromEntries(
          Object.entries(entity.options.columns).map(([name, column]) => [
            name,
            config.type === 'mysql' && column?.type === 'text' ? { ...column, type: 'longtext' } : column,
          ]),
        ),
      }),
  )
}
