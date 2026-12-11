import type { DataSource } from 'typeorm'
import { KbDocumentEntity, KbSectionEntity } from './entities.ts'
import type { KbDocSummary, KbDocumentInput, KbDocumentRow, KbSectionOutline, KbSectionRow } from '../kb/types.ts'

/** Administrative listing and writes; search is owned by the runtime KB tools. */
export class KbRepository {
  private readonly db: DataSource

  constructor(db: DataSource) {
    this.db = db
  }

  /** List documents (active by default) with their ordered section outlines. */
  async listDocs(includeArchived = false): Promise<KbDocSummary[]> {
    return this.db.transaction(async manager => {
      const docs = await manager.getRepository(KbDocumentEntity).find({
        where: includeArchived ? {} : { status: 'active' },
        order: { updated_at: 'DESC', id: 'ASC' },
      })
      if (docs.length === 0) return []

      const sections = await manager.getRepository(KbSectionEntity).find({
        order: { sort_order: 'ASC', id: 'ASC' },
      })
      const byDoc = new Map<string, KbSectionOutline[]>()
      for (const sec of sections) {
        const list = byDoc.get(sec.doc_id) ?? []
        list.push({
          sectionId: sec.id,
          heading: sec.heading,
          sourceLocation: sec.source_location,
          sourceAnchorUrl: sec.source_anchor_url,
          sortOrder: sec.sort_order,
        })
        byDoc.set(sec.doc_id, list)
      }

      return docs.map(doc => ({
        docId: doc.id,
        docTitle: doc.title,
        sourceType: doc.source_type,
        sourceUrl: doc.source_url,
        owner: doc.owner,
        sourceUpdatedAt: doc.source_updated_at,
        status: doc.status,
        createdAt: doc.created_at,
        updatedAt: doc.updated_at,
        sections: byDoc.get(doc.id) ?? [],
      }))
    })
  }

  /**
   * Transactionally upsert a document into `kb_documents` (marking it `active`)
   * and atomically replace all of its `kb_sections`.
   */
  async upsertDocument(docInput: KbDocumentInput, now = Date.now()): Promise<{ docId: string; sectionCount: number }> {
    return this.db.transaction(async manager => {
      const docs = manager.getRepository(KbDocumentEntity)
      const sections = manager.getRepository(KbSectionEntity)

      const existing = await docs.findOneBy({ id: docInput.id })
      const row: KbDocumentRow = {
        id: docInput.id,
        title: docInput.title,
        source_type: docInput.sourceType,
        source_url: docInput.sourceUrl ?? null,
        owner: docInput.owner ?? null,
        source_updated_at: docInput.sourceUpdatedAt ?? null,
        status: 'active',
        created_at: existing?.created_at ?? now,
        updated_at: now,
      }

      if (existing) {
        await docs.update({ id: docInput.id }, {
          title: row.title,
          source_type: row.source_type,
          source_url: row.source_url,
          owner: row.owner,
          source_updated_at: row.source_updated_at,
          status: row.status,
          updated_at: row.updated_at,
        })
      } else {
        await docs.insert(row)
      }

      await sections.delete({ doc_id: docInput.id })

      const sectionRows: KbSectionRow[] = docInput.sections.map((section, idx) => ({
        id: section.id,
        doc_id: docInput.id,
        source_location: section.sourceLocation,
        source_anchor_url: section.sourceAnchorUrl ?? null,
        original_quote: section.originalQuote ?? null,
        heading: section.heading,
        content: section.content,
        sort_order: section.sortOrder ?? idx + 1,
        updated_at: now,
      }))

      // Chunk inserts to stay well below SQLite's bind parameter limit
      for (let offset = 0; offset < sectionRows.length; offset += 50) {
        await sections.insert(sectionRows.slice(offset, offset + 50))
      }

      return { docId: docInput.id, sectionCount: sectionRows.length }
    })
  }

  /** Set a document's status to `archived`. Returns true if the document existed. */
  async archiveDocument(docId: string, now = Date.now()): Promise<boolean> {
    return this.db.transaction(async manager => {
      const docs = manager.getRepository(KbDocumentEntity)
      const existing = await docs.findOneBy({ id: docId })
      if (!existing) return false
      await docs.update({ id: docId }, { status: 'archived', updated_at: now })
      return true
    })
  }
}
