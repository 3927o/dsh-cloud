import { createDatabase, type DatabaseClient, type DatabaseConfig, type DatabaseModels } from '@dsh-cloud/database-client'
import { kbConfig } from './config.ts'
import { KbDocumentEntity, KbSectionEntity, kbEntities } from './entities.ts'
import { initializeKbSchema } from './schema.ts'

export function kbModels(config: DatabaseConfig): DatabaseModels {
  const entities = kbEntities(config)
  return {
    entities,
    initialize: runner => initializeKbSchema(runner, entities),
  }
}

export async function openKbDatabase(override?: DatabaseConfig): Promise<{ config: DatabaseConfig; db: DatabaseClient }> {
  const config = kbConfig(override)
  const db = await createDatabase(config, kbModels(config))
  return { config, db }
}

export { kbConfig } from './config.ts'
export { KbDocumentEntity, KbSectionEntity, kbEntities } from './entities.ts'
export { initializeKbSchema } from './schema.ts'
export { KbRepository } from './repository.ts'
export { KbDraftValidationError, parseKbDraft, validateKbDraft } from './parser.ts'
export {
  KB_DOC_STATUSES,
  KB_SOURCE_TYPES,
  type KbDocStatus,
  type KbDocSummary,
  type KbDocumentInput,
  type KbDocumentRow,
  type KbDraftValidationResult,
  type KbSearchHit,
  type KbSectionDetail,
  type KbSectionInput,
  type KbSectionOutline,
  type KbSectionRow,
  type KbSourceType,
  type KbTraceability,
} from './types.ts'
