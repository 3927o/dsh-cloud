import type { DatabaseAccess } from '@dsh-cloud/database-client'
import { KbDocumentEntity, KbSectionEntity } from './entities.ts'
import type {
  KbDocSummary,
  KbDocumentInput,
  KbDocumentRow,
  KbSearchHit,
  KbSectionDetail,
  KbSectionOutline,
  KbSectionRow,
} from './types.ts'

const CJK_STOP_SPLIT = /(?:怎么|如何|什么|请问|一下|可以|能否|多少|哪里|哪些|是否|是不是|有什么|有没有|需要|应该|吗|呢|啊|吧|的|了|和|与|及|在|对|把)/g

interface SearchTerm {
  text: string
  weight: number
  isPrimary: boolean
}

function buildSearchTerms(query: string): { normalizedQuery: string; terms: SearchTerm[] } {
  const normalizedQuery = query.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!normalizedQuery) return { normalizedQuery: '', terms: [] }

  const seen = new Map<string, SearchTerm>()
  const addTerm = (text: string, weight: number, isPrimary: boolean) => {
    const clean = text.trim()
    if (!clean) return
    const existing = seen.get(clean)
    if (!existing || weight > existing.weight) {
      seen.set(clean, { text: clean, weight, isPrimary: isPrimary || Boolean(existing?.isPrimary) })
    }
  }

  // Split on whitespace and punctuation
  const rawTokens = normalizedQuery
    .split(/[\s,，。、？！?!；;：:()（）【】[\]《》"'“”‘’/\\|·—–-]+/)
    .filter(Boolean)

  for (const token of rawTokens) {
    // Extract ASCII/alphanumeric runs
    const asciiMatches = token.match(/[a-z0-9._-]+/g) ?? []
    for (const word of asciiMatches) {
      if (word.length >= 2 || rawTokens.length === 1) {
        addTerm(word, 1.0, true)
      }
    }

    // Extract CJK runs
    const cjkMatches = token.match(/[\u4e00-\u9fff]+/g) ?? []
    for (const run of cjkMatches) {
      if (run.length >= 2) addTerm(run, 1.0, true)
      const subChunks = run
        .split(CJK_STOP_SPLIT)
        .map(s => s.trim())
        .filter(Boolean)
      for (const chunk of subChunks) {
        if (chunk.length >= 2) {
          addTerm(chunk, 0.9, true)
          if (chunk.length > 2) {
            for (let i = 0; i <= chunk.length - 2; i++) {
              addTerm(chunk.slice(i, i + 2), 0.45, false)
            }
          }
        }
      }
      if (run.length > 2) {
        for (let i = 0; i <= run.length - 2; i++) {
          addTerm(run.slice(i, i + 2), 0.35, false)
        }
      }
    }
  }

  // Fallback for single-character queries (e.g. "假")
  if (seen.size === 0) {
    for (const token of rawTokens) {
      addTerm(token, 1.0, true)
    }
  }

  return { normalizedQuery, terms: [...seen.values()] }
}

function countOccurrences(haystack: string, needle: string, cap = 5): number {
  if (!needle || !haystack) return 0
  let count = 0
  let pos = 0
  while (count < cap) {
    const idx = haystack.indexOf(needle, pos)
    if (idx === -1) break
    count++
    pos = idx + needle.length
  }
  return count
}

function buildSnippet(content: string, needles: string[], maxLen = 220): string {
  const flat = content.replace(/\r\n?/g, '\n').replace(/\n{2,}/g, '\n').trim()
  if (flat.length <= maxLen) return flat

  const lower = flat.toLowerCase()
  let bestIdx = -1
  for (const needle of needles) {
    const idx = lower.indexOf(needle)
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
      bestIdx = idx
    }
  }

  if (bestIdx === -1) return flat.slice(0, maxLen).trimEnd() + '…'

  const half = Math.floor(maxLen / 2)
  const start = Math.max(0, bestIdx - Math.floor(half * 0.6))
  const end = Math.min(flat.length, start + maxLen)
  const slice = flat.slice(start, end).trim()
  return `${start > 0 ? '…' : ''}${slice}${end < flat.length ? '…' : ''}`
}

function toSectionDetail(doc: KbDocumentRow, section: KbSectionRow): KbSectionDetail {
  return {
    docId: doc.id,
    docTitle: doc.title,
    sourceType: doc.source_type,
    sourceUrl: doc.source_url,
    owner: doc.owner,
    sourceUpdatedAt: doc.source_updated_at,
    sectionId: section.id,
    heading: section.heading,
    sourceLocation: section.source_location,
    sourceAnchorUrl: section.source_anchor_url,
    originalQuote: section.original_quote,
    content: section.content,
    sortOrder: section.sort_order,
    updatedAt: section.updated_at,
  }
}

/**
 * Live Knowledge Base repository backed by `@dsh-cloud/database-client`.
 * Performs direct database queries on every call with zero in-memory caching.
 */
export class KbRepository {
  private readonly db: DatabaseAccess

  constructor(db: DatabaseAccess) {
    this.db = db
  }

  /** List documents (active by default) with their ordered section outlines. */
  async listDocs(includeArchived = false): Promise<KbDocSummary[]> {
    return this.db.read(async manager => {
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

  /** Live search over active `kb_sections` joined with `kb_documents`. */
  async search(query: string, limit = 8): Promise<KbSearchHit[]> {
    const { normalizedQuery, terms } = buildSearchTerms(query)
    if (!normalizedQuery || terms.length === 0) return []
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit) || 8))

    return this.db.read(async manager => {
      const docs = await manager.getRepository(KbDocumentEntity).find({ where: { status: 'active' } })
      if (docs.length === 0) return []
      const docMap = new Map(docs.map(d => [d.id, d]))
      const sections = await manager.getRepository(KbSectionEntity).find({
        order: { sort_order: 'ASC', id: 'ASC' },
      })

      const primaryCount = terms.filter(t => t.isPrimary).length
      const hits: KbSearchHit[] = []

      for (const section of sections) {
        const doc = docMap.get(section.doc_id)
        if (!doc) continue

        const headingLower = section.heading.toLowerCase()
        const locLower = section.source_location.toLowerCase()
        const contentLower = section.content.toLowerCase()
        const quoteLower = (section.original_quote ?? '').toLowerCase()
        const titleLower = doc.title.toLowerCase()

        let score = 0
        let matchedPrimary = 0
        const matchedNeedles: string[] = []

        // Exact phrase bonus
        if (normalizedQuery.length >= 2) {
          if (headingLower.includes(normalizedQuery)) {
            score += 30
            matchedNeedles.push(normalizedQuery)
          }
          if (locLower.includes(normalizedQuery)) {
            score += 24
            matchedNeedles.push(normalizedQuery)
          }
          if (contentLower.includes(normalizedQuery)) {
            score += 18
            matchedNeedles.push(normalizedQuery)
          }
          if (quoteLower.includes(normalizedQuery)) {
            score += 12
          }
          if (titleLower.includes(normalizedQuery)) {
            score += 8
          }
        }

        for (const term of terms) {
          const hHits = countOccurrences(headingLower, term.text, 3)
          const lHits = countOccurrences(locLower, term.text, 3)
          const cHits = countOccurrences(contentLower, term.text, 5)
          const qHits = countOccurrences(quoteLower, term.text, 2)
          const tHits = countOccurrences(titleLower, term.text, 2)

          const termScore =
            (hHits > 0 ? 14 + (hHits - 1) * 3 : 0) +
            (lHits > 0 ? 12 + (lHits - 1) * 2 : 0) +
            (cHits > 0 ? 8 + (cHits - 1) * 2 : 0) +
            (qHits > 0 ? 5 : 0) +
            (tHits > 0 ? 4 : 0)

          if (termScore > 0) {
            score += termScore * term.weight
            if (term.isPrimary) matchedPrimary++
            matchedNeedles.push(term.text)
          }
        }

        if (score <= 0) continue

        // Coverage bonus when multiple primary terms match
        if (primaryCount > 1 && matchedPrimary > 1) {
          score += (matchedPrimary / primaryCount) * 15
        }

        const snippetNeedles = [...new Set(matchedNeedles)].sort((a, b) => b.length - a.length)
        hits.push({
          docId: doc.id,
          docTitle: doc.title,
          sourceType: doc.source_type,
          sourceUrl: doc.source_url,
          owner: doc.owner,
          sourceUpdatedAt: doc.source_updated_at,
          sectionId: section.id,
          heading: section.heading,
          sourceLocation: section.source_location,
          sourceAnchorUrl: section.source_anchor_url,
          originalQuote: section.original_quote,
          snippet: buildSnippet(section.content, snippetNeedles),
          score: Math.round(score * 100) / 100,
        })
      }

      hits.sort((a, b) => b.score - a.score || a.docId.localeCompare(b.docId) || a.sectionId.localeCompare(b.sectionId))
      return hits.slice(0, safeLimit)
    })
  }

  /**
   * Read full section(s) of a document with complete original-document traceability.
   * Returns an empty array if the document (or requested section) does not exist or is archived.
   */
  async readSection(docId: string, sectionId?: string, includeArchived = false): Promise<KbSectionDetail[]> {
    return this.db.read(async manager => {
      const doc = await manager.getRepository(KbDocumentEntity).findOneBy(
        includeArchived ? { id: docId } : { id: docId, status: 'active' },
      )
      if (!doc) return []

      const sections = await manager.getRepository(KbSectionEntity).find({
        where: sectionId ? { doc_id: docId, id: sectionId } : { doc_id: docId },
        order: { sort_order: 'ASC', id: 'ASC' },
      })
      return sections.map(section => toSectionDetail(doc, section))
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
