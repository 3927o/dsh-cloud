/**
 * Read-only, zero-cache Knowledge Base tools plugin for the Onboarding QA profile.
 *
 * Reads live from `kb_documents` and `kb_sections` on every tool call (no in-memory caching),
 * resolving database connection settings from `KB_DATABASE_*` with fallback to `DATABASE_*`.
 * Returns complete original-document traceability in both model-facing text and `presentationMeta`.
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import Database from 'better-sqlite3'

type KbDbConfig =
  | { type: 'sqlite'; path: string }
  | { type: 'postgres'; url: string; poolSize: number }
  | { type: 'mysql'; url: string; poolSize: number }

interface KbDocumentRow {
  id: string
  title: string
  source_type: string
  source_url: string | null
  owner: string | null
  source_updated_at: string | null
  status: string
  created_at: number
  updated_at: number
}

interface KbSectionRow {
  id: string
  doc_id: string
  source_location: string
  source_anchor_url: string | null
  original_quote: string | null
  heading: string
  content: string
  sort_order: number
  updated_at: number
}

type KbCitation = {
  docId: string
  title: string
  sourceType: string
  sourceLocation: string
  sourceUrl: string | null
  originalQuote: string | null
  owner: string | null
  sourceUpdatedAt: string | null
}

interface KbSectionOutline {
  sectionId: string
  heading: string
  sourceLocation: string
  sourceAnchorUrl: string | null
  sortOrder: number
}

interface KbDocSummary {
  docId: string
  docTitle: string
  sourceType: string
  sourceUrl: string | null
  owner: string | null
  sourceUpdatedAt: string | null
  sections: KbSectionOutline[]
}

interface KbSearchHit {
  docId: string
  docTitle: string
  sourceType: string
  sourceUrl: string | null
  owner: string | null
  sourceUpdatedAt: string | null
  sectionId: string
  heading: string
  sourceLocation: string
  sourceAnchorUrl: string | null
  originalQuote: string | null
  snippet: string
  score: number
}

interface KbSectionDetail {
  docId: string
  docTitle: string
  sourceType: string
  sourceUrl: string | null
  owner: string | null
  sourceUpdatedAt: string | null
  sectionId: string
  heading: string
  sourceLocation: string
  sourceAnchorUrl: string | null
  originalQuote: string | null
  content: string
  sortOrder: number
}

interface RemotePoolEntry {
  key: string
  query: <T>(sql: string, params?: unknown[]) => Promise<T[]>
  close: () => Promise<void>
}

const CJK_STOP_SPLIT = /(?:怎么|如何|什么|请问|一下|可以|能否|多少|哪里|哪些|是否|是不是|有什么|有没有|需要|应该|吗|呢|啊|吧|的|了|和|与|及|在|对|把)/g

const NULLABLE_STRING_SCHEMA = {
  oneOf: [{ type: 'string' }, { type: 'null' }],
} as const

interface SearchTerm {
  text: string
  weight: number
  isPrimary: boolean
}

function readEnv(name: string): string | undefined {
  const kbValue = process.env[`KB_${name}`]?.trim()
  if (kbValue) return kbValue
  const fallback = process.env[name]?.trim()
  if (fallback) return fallback
  return undefined
}

function resolveKbDbConfig(): KbDbConfig {
  const type = readEnv('DATABASE_TYPE') || 'sqlite'
  if (type === 'sqlite') {
    const rawPath = readEnv('DATABASE_PATH')
    return { type: 'sqlite', path: resolve(rawPath || resolve(process.cwd(), 'data/dsh-cloud.sqlite')) }
  }
  if (type !== 'postgres' && type !== 'mysql') {
    throw new Error(`Unsupported KB database type: ${type}`)
  }
  const url = readEnv('DATABASE_URL')
  if (!url) {
    throw new Error(`KB_DATABASE_URL or DATABASE_URL is required for ${type}`)
  }
  const poolSize = Math.max(1, Math.floor(Number(readEnv('DATABASE_POOL_SIZE') || 10)) || 10)
  return { type, url, poolSize }
}

function isMissingTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const record = error as { code?: string; message?: string }
  if (record.code === '42P01' || record.code === 'ER_NO_SUCH_TABLE') return true
  const msg = String(record.message ?? '')
  return /no such table/i.test(msg) || /doesn't exist/i.test(msg) || /does not exist/i.test(msg)
}

function createRemotePoolManager() {
  const pools = new Map<string, Promise<RemotePoolEntry>>()

  async function getPool(config: Extract<KbDbConfig, { type: 'postgres' | 'mysql' }>): Promise<RemotePoolEntry> {
    const key = `${config.type}:${config.url}:${config.poolSize}`
    let pending = pools.get(key)
    if (!pending) {
      pending = (async () => {
        if (config.type === 'postgres') {
          const pg = await import('pg')
          const pool = new pg.Pool({ connectionString: config.url, max: config.poolSize })
          return {
            key,
            query: async <T>(sql: string, params: unknown[] = []) => {
              let idx = 0
              const pgSql = sql.replace(/\?/g, () => `$${++idx}`)
              const res = await pool.query(pgSql, params)
              return res.rows as T[]
            },
            close: () => pool.end(),
          }
        }
        const mysql = await import('mysql2/promise')
        const pool = mysql.createPool({ uri: config.url, connectionLimit: config.poolSize })
        return {
          key,
          query: async <T>(sql: string, params: unknown[] = []) => {
            const [rows] = await pool.query(sql, params)
            return rows as T[]
          },
          close: () => pool.end(),
        }
      })()
      pools.set(key, pending)
      pending.catch(() => {
        if (pools.get(key) === pending) pools.delete(key)
      })
    }
    return pending
  }

  async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const config = resolveKbDbConfig()
    if (config.type === 'sqlite') {
      if (!existsSync(config.path)) return []
      let db: Database.Database | undefined
      try {
        // Short-lived direct read per tool call guarantees zero caching and zero lingering Windows file locks.
        db = new Database(config.path, { fileMustExist: true, timeout: 5000 })
        return db.prepare(sql).all(...params) as T[]
      } catch (error) {
        if (isMissingTableError(error)) return []
        throw error
      } finally {
        db?.close()
      }
    }

    const pool = await getPool(config)
    try {
      return await pool.query<T>(sql, params)
    } catch (error) {
      if (isMissingTableError(error)) return []
      throw error
    }
  }

  async function closeAll(): Promise<void> {
    const entries = [...pools.values()]
    pools.clear()
    await Promise.allSettled(entries.map(async entryPromise => {
      const entry = await entryPromise
      await entry.close()
    }))
  }

  return { query, closeAll }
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

  const rawTokens = normalizedQuery
    .split(/[\s,，。、？！?!；;：:()（）【】[\]《》"'“”‘’/\\|·—–-]+/)
    .filter(Boolean)

  for (const token of rawTokens) {
    const asciiMatches = token.match(/[a-z0-9._-]+/g) ?? []
    for (const word of asciiMatches) {
      if (word.length >= 2 || rawTokens.length === 1) {
        addTerm(word, 1.0, true)
      }
    }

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

function toCitation(source: {
  docId: string
  docTitle: string
  sourceType: string
  sourceLocation: string
  sourceAnchorUrl?: string | null
  sourceUrl: string | null
  originalQuote?: string | null
  owner: string | null
  sourceUpdatedAt: string | null
}): KbCitation {
  return {
    docId: source.docId,
    title: source.docTitle,
    sourceType: source.sourceType,
    sourceLocation: source.sourceLocation,
    sourceUrl: source.sourceAnchorUrl ?? source.sourceUrl ?? null,
    originalQuote: source.originalQuote ?? null,
    owner: source.owner ?? null,
    sourceUpdatedAt: source.sourceUpdatedAt ?? null,
  }
}

function formatTraceabilityLines(item: {
  docId: string
  docTitle: string
  sourceType: string
  sourceLocation: string
  sourceUrl: string | null
  sourceAnchorUrl: string | null
  originalQuote: string | null
  owner: string | null
  sourceUpdatedAt: string | null
}): string[] {
  const lines: string[] = [
    `原文档：${item.docTitle}（docId: ${item.docId}，类型: ${item.sourceType}）`,
    `原文档位置：${item.sourceLocation}`,
  ]
  const effectiveUrl = item.sourceAnchorUrl ?? item.sourceUrl
  if (effectiveUrl) {
    lines.push(`原文档链接：${effectiveUrl}`)
  }
  if (item.sourceAnchorUrl && item.sourceUrl && item.sourceAnchorUrl !== item.sourceUrl) {
    lines.push(`文档主页链接：${item.sourceUrl}`)
  }
  const metaParts: string[] = []
  if (item.owner) metaParts.push(`维护人：${item.owner}`)
  if (item.sourceUpdatedAt) metaParts.push(`更新日期：${item.sourceUpdatedAt}`)
  if (metaParts.length > 0) {
    lines.push(metaParts.join(' | '))
  }
  if (item.originalQuote) {
    lines.push(`原文摘录：「${item.originalQuote}」`)
  }
  return lines
}

function createKbTools(db: ReturnType<typeof createRemotePoolManager>) {
  async function loadActiveDocs(): Promise<KbDocumentRow[]> {
    return db.query<KbDocumentRow>(
      `SELECT id, title, source_type, source_url, owner, source_updated_at, status, created_at, updated_at
       FROM kb_documents
       WHERE status = ?
       ORDER BY updated_at DESC, id ASC`,
      ['active'],
    )
  }

  async function loadAllActiveSections(): Promise<{ docs: KbDocumentRow[]; sections: KbSectionRow[] }> {
    const docs = await loadActiveDocs()
    if (docs.length === 0) return { docs: [], sections: [] }
    const sections = await db.query<KbSectionRow>(
      `SELECT s.id, s.doc_id, s.source_location, s.source_anchor_url, s.original_quote, s.heading, s.content, s.sort_order, s.updated_at
       FROM kb_sections s
       INNER JOIN kb_documents d ON d.id = s.doc_id
       WHERE d.status = ?
       ORDER BY s.sort_order ASC, s.id ASC`,
      ['active'],
    )
    return { docs, sections }
  }

  const kbListDocsTool = defineTool({
    name: 'kb_list_docs',
    description:
      '列出当前知识库中所有生效（active）的原文档及其章节目录（包含原文档标题、类型、链接、维护人、更新日期及各章节的原文档位置）。用于了解知识库覆盖范围或定位需要阅读的 docId / sectionId。',
    parameters: {},
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          docs: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                docId: { type: 'string', required: true },
                docTitle: { type: 'string', required: true },
                sourceType: { type: 'string', required: true },
                sourceUrl: { ...NULLABLE_STRING_SCHEMA, required: true },
                owner: { ...NULLABLE_STRING_SCHEMA, required: true },
                sourceUpdatedAt: { ...NULLABLE_STRING_SCHEMA, required: true },
                sections: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      sectionId: { type: 'string', required: true },
                      heading: { type: 'string', required: true },
                      sourceLocation: { type: 'string', required: true },
                      sourceAnchorUrl: { ...NULLABLE_STRING_SCHEMA, required: true },
                      sortOrder: { type: 'integer', required: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
      render(_args, value) {
        if (value.docs.length === 0) {
          return [{ type: 'text', text: '当前知识库中暂无生效文档。请确认是否已通过 kb:import 导入文档。' }]
        }
        const blocks = value.docs.map((doc, idx) => {
          const lines: string[] = [
            `[${idx + 1}] ${doc.docTitle}`,
            `  docId: ${doc.docId} | 类型: ${doc.sourceType}`,
          ]
          if (doc.sourceUrl) lines.push(`  原文档链接: ${doc.sourceUrl}`)
          const meta: string[] = []
          if (doc.owner) meta.push(`维护人: ${doc.owner}`)
          if (doc.sourceUpdatedAt) meta.push(`更新日期: ${doc.sourceUpdatedAt}`)
          if (meta.length > 0) lines.push(`  ${meta.join(' | ')}`)
          lines.push(`  章节大纲（共 ${doc.sections.length} 节）：`)
          for (const sec of doc.sections) {
            const urlPart = sec.sourceAnchorUrl ? ` | 链接: ${sec.sourceAnchorUrl}` : ''
            lines.push(`    - ${sec.heading} (sectionId: ${sec.sectionId} | 原文档位置: ${sec.sourceLocation}${urlPart})`)
          }
          return lines.join('\n')
        })
        return [{ type: 'text', text: `共找到 ${value.docs.length} 份生效原文档：\n\n${blocks.join('\n\n')}` }]
      },
      presentationMeta(_args, value) {
        return {
          citations: value.docs.map(doc =>
            toCitation({
              docId: doc.docId,
              docTitle: doc.docTitle,
              sourceType: doc.sourceType,
              sourceLocation: doc.sections.length > 0 ? `文档目录（共 ${doc.sections.length} 节）` : '文档目录',
              sourceUrl: doc.sourceUrl,
              owner: doc.owner,
              sourceUpdatedAt: doc.sourceUpdatedAt,
            }),
          ),
        }
      },
    },
    async execute(_args, exec) {
      exec.signal.throwIfAborted()
      const { docs, sections } = await loadAllActiveSections()
      exec.signal.throwIfAborted()

      const byDoc = new Map<string, KbSectionOutline[]>()
      for (const sec of sections) {
        const list = byDoc.get(sec.doc_id) ?? []
        list.push({
          sectionId: sec.id,
          heading: sec.heading,
          sourceLocation: sec.source_location,
          sourceAnchorUrl: sec.source_anchor_url ?? null,
          sortOrder: Number(sec.sort_order),
        })
        byDoc.set(sec.doc_id, list)
      }

      const result: KbDocSummary[] = docs.map(doc => ({
        docId: doc.id,
        docTitle: doc.title,
        sourceType: doc.source_type,
        sourceUrl: doc.source_url ?? null,
        owner: doc.owner ?? null,
        sourceUpdatedAt: doc.source_updated_at ?? null,
        sections: byDoc.get(doc.id) ?? [],
      }))
      return { docs: result }
    },
  })

  const kbSearchTool = defineTool({
    name: 'kb_search',
    description:
      '按关键词或自然语言问题实时检索知识库中生效（active）的章节内容，返回按相关性排序的摘要及完整原文档溯源信息（原文档标题、位置、链接、原文摘录、维护人、更新日期）。支持中英文多词检索。',
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: '检索关键词或问题，例如 "事假审批流程"、"迟到扣款"、"试用期转正"。',
      },
      limit: {
        type: 'integer',
        description: '最多返回的匹配条数，默认 8，范围 1-20。',
      },
    },
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', required: true },
          hits: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                docId: { type: 'string', required: true },
                docTitle: { type: 'string', required: true },
                sourceType: { type: 'string', required: true },
                sourceUrl: { ...NULLABLE_STRING_SCHEMA, required: true },
                owner: { ...NULLABLE_STRING_SCHEMA, required: true },
                sourceUpdatedAt: { ...NULLABLE_STRING_SCHEMA, required: true },
                sectionId: { type: 'string', required: true },
                heading: { type: 'string', required: true },
                sourceLocation: { type: 'string', required: true },
                sourceAnchorUrl: { ...NULLABLE_STRING_SCHEMA, required: true },
                originalQuote: { ...NULLABLE_STRING_SCHEMA, required: true },
                snippet: { type: 'string', required: true },
                score: { type: 'number', required: true },
              },
            },
          },
        },
      },
      render(_args, value) {
        if (value.hits.length === 0) {
          return [
            {
              type: 'text',
              text: `未在生效知识库中检索到与「${value.query}」匹配的内容。建议拆分关键词重试，或调用 kb_list_docs 查看当前文档目录。`,
            },
          ]
        }
        const blocks = value.hits.map((hit, idx) => {
          const lines: string[] = [
            `[${idx + 1}] ${hit.heading}（sectionId: ${hit.sectionId}，相关度: ${hit.score}）`,
            ...formatTraceabilityLines(hit).map(line => `  ${line}`),
            `  内容摘要：${hit.snippet}`,
          ]
          return lines.join('\n')
        })
        return [
          {
            type: 'text',
            text: `检索「${value.query}」共命中 ${value.hits.length} 条相关章节（如需核对完整条款请调用 kb_read_section）：\n\n${blocks.join('\n\n')}`,
          },
        ]
      },
      presentationMeta(_args, value) {
        return {
          citations: value.hits.map(hit => toCitation(hit)),
        }
      },
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const { normalizedQuery, terms } = buildSearchTerms(args.query)
      if (!normalizedQuery || terms.length === 0) {
        return { query: args.query, hits: [] }
      }
      const safeLimit = Math.max(1, Math.min(20, Math.floor(args.limit ?? 8) || 8))

      const { docs, sections } = await loadAllActiveSections()
      exec.signal.throwIfAborted()
      if (docs.length === 0 || sections.length === 0) {
        return { query: args.query, hits: [] }
      }

      const docMap = new Map(docs.map(d => [d.id, d]))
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

        if (primaryCount > 1 && matchedPrimary > 1) {
          score += (matchedPrimary / primaryCount) * 15
        }

        const snippetNeedles = [...new Set(matchedNeedles)].sort((a, b) => b.length - a.length)
        hits.push({
          docId: doc.id,
          docTitle: doc.title,
          sourceType: doc.source_type,
          sourceUrl: doc.source_url ?? null,
          owner: doc.owner ?? null,
          sourceUpdatedAt: doc.source_updated_at ?? null,
          sectionId: section.id,
          heading: section.heading,
          sourceLocation: section.source_location,
          sourceAnchorUrl: section.source_anchor_url ?? null,
          originalQuote: section.original_quote ?? null,
          snippet: buildSnippet(section.content, snippetNeedles),
          score: Math.round(score * 100) / 100,
        })
      }

      hits.sort((a, b) => b.score - a.score || a.docId.localeCompare(b.docId) || a.sectionId.localeCompare(b.sectionId))
      return { query: args.query, hits: hits.slice(0, safeLimit) }
    },
  })

  const kbReadSectionTool = defineTool({
    name: 'kb_read_section',
    description:
      '读取指定生效文档的某个章节（传入 docId + sectionId 或仅传 sectionId）或整篇文档的全部章节（仅传 docId），返回完整正文及原文档溯源元数据。',
    parameters: {
      docId: {
        type: 'string',
        description: '文档 ID（来自 kb_list_docs 或 kb_search）。若省略 sectionId，则读取该文档全部生效章节。',
      },
      sectionId: {
        type: 'string',
        description: '可选，具体章节 ID（来自 kb_list_docs 或 kb_search）。可单独传入，或与 docId 一同传入。',
      },
    },
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          found: { type: 'boolean', required: true },
          sections: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                docId: { type: 'string', required: true },
                docTitle: { type: 'string', required: true },
                sourceType: { type: 'string', required: true },
                sourceUrl: { ...NULLABLE_STRING_SCHEMA, required: true },
                owner: { ...NULLABLE_STRING_SCHEMA, required: true },
                sourceUpdatedAt: { ...NULLABLE_STRING_SCHEMA, required: true },
                sectionId: { type: 'string', required: true },
                heading: { type: 'string', required: true },
                sourceLocation: { type: 'string', required: true },
                sourceAnchorUrl: { ...NULLABLE_STRING_SCHEMA, required: true },
                originalQuote: { ...NULLABLE_STRING_SCHEMA, required: true },
                content: { type: 'string', required: true },
                sortOrder: { type: 'integer', required: true },
              },
            },
          },
        },
      },
      render(args, value) {
        if (!value.found || value.sections.length === 0) {
          const target = [args.docId ? `docId=${args.docId}` : '', args.sectionId ? `sectionId=${args.sectionId}` : '']
            .filter(Boolean)
            .join(', ')
          return [
            {
              type: 'text',
              text: target
                ? `未找到对应的生效章节（${target}），该文档可能不存在或已归档。`
                : '请至少提供 docId 或 sectionId 中的一项。',
            },
          ]
        }
        const blocks = value.sections.map((sec, idx) => {
          const lines: string[] = [
            `=== [${idx + 1}] ${sec.heading}（sectionId: ${sec.sectionId}） ===`,
            ...formatTraceabilityLines(sec),
            '--- 正文 ---',
            sec.content,
          ]
          return lines.join('\n')
        })
        return [{ type: 'text', text: blocks.join('\n\n') }]
      },
      presentationMeta(_args, value) {
        return {
          citations: value.sections.map(sec => toCitation(sec)),
        }
      },
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const docId = args.docId?.trim() || undefined
      const sectionId = args.sectionId?.trim() || undefined
      if (!docId && !sectionId) {
        return { found: false, sections: [] }
      }

      const conditions = ['d.status = ?']
      const params: unknown[] = ['active']
      if (docId) {
        conditions.push('s.doc_id = ?')
        params.push(docId)
      }
      if (sectionId) {
        conditions.push('s.id = ?')
        params.push(sectionId)
      }

      const rows = await db.query<{
        doc_id: string
        doc_title: string
        source_type: string
        source_url: string | null
        owner: string | null
        source_updated_at: string | null
        section_id: string
        heading: string
        source_location: string
        source_anchor_url: string | null
        original_quote: string | null
        content: string
        sort_order: number
      }>(
        `SELECT
           d.id AS doc_id,
           d.title AS doc_title,
           d.source_type AS source_type,
           d.source_url AS source_url,
           d.owner AS owner,
           d.source_updated_at AS source_updated_at,
           s.id AS section_id,
           s.heading AS heading,
           s.source_location AS source_location,
           s.source_anchor_url AS source_anchor_url,
           s.original_quote AS original_quote,
           s.content AS content,
           s.sort_order AS sort_order
         FROM kb_sections s
         INNER JOIN kb_documents d ON d.id = s.doc_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY s.sort_order ASC, s.id ASC`,
        params,
      )
      exec.signal.throwIfAborted()

      const sections: KbSectionDetail[] = rows.map(row => ({
        docId: row.doc_id,
        docTitle: row.doc_title,
        sourceType: row.source_type,
        sourceUrl: row.source_url ?? null,
        owner: row.owner ?? null,
        sourceUpdatedAt: row.source_updated_at ?? null,
        sectionId: row.section_id,
        heading: row.heading,
        sourceLocation: row.source_location,
        sourceAnchorUrl: row.source_anchor_url ?? null,
        originalQuote: row.original_quote ?? null,
        content: row.content,
        sortOrder: Number(row.sort_order),
      }))
      return { found: sections.length > 0, sections }
    },
  })

  return [kbListDocsTool, kbSearchTool, kbReadSectionTool]
}

export const name = 'kb-tools'
export const inject = ['tools']

export function apply(ctx: Context): void {
  const db = createRemotePoolManager()
  ctx.effect(() => () => db.closeAll(), 'kb-tools: close remote database pools')
  for (const tool of createKbTools(db)) {
    ctx.tools.register(tool)
  }
}
