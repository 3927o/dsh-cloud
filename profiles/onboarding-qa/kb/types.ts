/** Knowledge Base data shared by the runtime tools and the maintenance CLI. */
export const KB_SOURCE_TYPES = ['dingdoc', 'pptx', 'docx', 'pdf', 'other'] as const
export type KbSourceType = (typeof KB_SOURCE_TYPES)[number]

export const KB_DOC_STATUSES = ['active', 'archived'] as const
export type KbDocStatus = (typeof KB_DOC_STATUSES)[number]

export interface KbDocumentRow {
  id: string
  title: string
  source_type: KbSourceType
  source_url: string | null
  owner: string | null
  source_updated_at: string | null
  status: KbDocStatus
  created_at: number
  updated_at: number
}

export interface KbSectionRow {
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

export interface KbSectionInput {
  id: string
  heading: string
  sourceLocation: string
  sourceAnchorUrl?: string | null
  originalQuote?: string | null
  content: string
  sortOrder: number
}

export interface KbDocumentInput {
  id: string
  title: string
  sourceType: KbSourceType
  sourceUrl?: string | null
  owner?: string | null
  sourceUpdatedAt?: string | null
  sections: KbSectionInput[]
}

export interface KbSectionOutline {
  sectionId: string
  heading: string
  sourceLocation: string
  sourceAnchorUrl: string | null
  sortOrder: number
}

export interface KbDocSummary {
  docId: string
  docTitle: string
  sourceType: KbSourceType
  sourceUrl: string | null
  owner: string | null
  sourceUpdatedAt: string | null
  status: KbDocStatus
  createdAt: number
  updatedAt: number
  sections: KbSectionOutline[]
}

export interface KbTraceability {
  docId: string
  docTitle: string
  sourceType: KbSourceType
  sourceUrl: string | null
  owner: string | null
  sourceUpdatedAt: string | null
  sectionId: string
  heading: string
  sourceLocation: string
  sourceAnchorUrl: string | null
  originalQuote: string | null
}

export interface KbSearchHit extends KbTraceability {
  snippet: string
  score: number
}

export interface KbSectionDetail extends KbTraceability {
  content: string
  sortOrder: number
  updatedAt: number
}

export type KbDraftValidationResult =
  | { ok: true; draft: KbDocumentInput }
  | { ok: false; errors: string[] }
