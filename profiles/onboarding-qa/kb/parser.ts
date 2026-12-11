import {
  KB_SOURCE_TYPES,
  type KbDocumentInput,
  type KbDraftValidationResult,
  type KbSectionInput,
  type KbSourceType,
} from './types.ts'

export class KbDraftValidationError extends Error {
  readonly errors: string[]

  constructor(errors: string[]) {
    super(`KB draft validation failed (${errors.length} issue${errors.length === 1 ? '' : 's'}):\n- ${errors.join('\n- ')}`)
    this.name = 'KbDraftValidationError'
    this.errors = errors
  }
}

interface RawSection {
  level: 2 | 3
  heading: string
  headingLine: number
  lines: string[]
}

function unquoteYamlScalar(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === 'null' || trimmed === '~') return null
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .trim() || null
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'").trim() || null
  }
  return trimmed
}

function parseFrontmatter(lines: string[], errors: string[]): { meta: Record<string, string | null>; bodyStartLine: number } {
  const meta: Record<string, string | null> = {}
  if (lines[0]?.trim() !== '---') {
    errors.push('Line 1: missing YAML frontmatter opening delimiter "---"')
    return { meta, bodyStartLine: 0 }
  }
  let endIndex = -1
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      endIndex = i
      break
    }
  }
  if (endIndex === -1) {
    errors.push('Frontmatter is not closed: missing closing "---" delimiter')
    return { meta, bodyStartLine: lines.length }
  }
  for (let i = 1; i < endIndex; i++) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const sep = line.indexOf(':')
    if (sep <= 0) {
      errors.push(`Line ${i + 1}: invalid frontmatter entry "${trimmed}" (expected "key: value")`)
      continue
    }
    const key = line.slice(0, sep).trim()
    const rawValue = line.slice(sep + 1)
    meta[key] = unquoteYamlScalar(rawValue)
  }
  return { meta, bodyStartLine: endIndex + 1 }
}

function stripNonCodeHtmlComments(text: string): string {
  const lines = text.split('\n')
  const out: string[] = []
  let fence: string | null = null
  let inComment = false

  for (const line of lines) {
    const trimmed = line.trim()
    if (!inComment) {
      const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
      if (fenceMatch) {
        const marker = fenceMatch[1][0]
        if (!fence) fence = marker
        else if (fence === marker && trimmed === fenceMatch[1]) fence = null
        out.push(line)
        continue
      }
    }
    if (fence) {
      out.push(line)
      continue
    }

    let current = line
    let result = ''
    while (current.length > 0) {
      if (inComment) {
        const closeIdx = current.indexOf('-->')
        if (closeIdx === -1) {
          current = ''
        } else {
          inComment = false
          current = current.slice(closeIdx + 3)
        }
      } else {
        const openIdx = current.indexOf('<!--')
        if (openIdx === -1) {
          result += current
          current = ''
        } else {
          result += current.slice(0, openIdx)
          const rest = current.slice(openIdx + 4)
          const closeIdx = rest.indexOf('-->')
          if (closeIdx === -1) {
            inComment = true
            current = ''
          } else {
            current = rest.slice(closeIdx + 3)
          }
        }
      }
    }
    if (result.trim() !== '' || line.trim() === '') out.push(result)
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

interface ParsedLeadingMeta {
  sourceLocation: string | null
  sourceAnchorUrl: string | null
  originalQuote: string | null
  sectionId: string | null
  hasAnyMetadataComment: boolean
  bodyLines: string[]
}

function parseLeadingSectionComments(lines: string[]): ParsedLeadingMeta {
  let sourceLocation: string | null = null
  let sourceAnchorUrl: string | null = null
  let originalQuote: string | null = null
  let sectionId: string | null = null
  let hasAnyMetadataComment = false

  let i = 0
  while (i < lines.length) {
    const trimmed = lines[i].trim()
    if (trimmed === '') {
      i++
      continue
    }
    if (!trimmed.startsWith('<!--')) break

    // Collect single-line or multi-line HTML comment
    let commentText = trimmed
    let endLine = i
    while (!commentText.includes('-->') && endLine + 1 < lines.length) {
      endLine++
      commentText += '\n' + lines[endLine]
    }
    const closeIdx = commentText.indexOf('-->')
    if (closeIdx === -1) break

    const trailing = commentText.slice(closeIdx + 3).trim()
    if (trailing.length > 0) break

    const inner = commentText.slice(4, closeIdx).trim()
    const metaMatch = /^([a-zA-Z0-9_-]+)\s*:\s*([\s\S]*)$/.exec(inner)
    if (metaMatch) {
      const key = metaMatch[1].toLowerCase()
      const value = metaMatch[2].trim()
      if (key === 'source-location') {
        hasAnyMetadataComment = true
        sourceLocation = value || null
      } else if (key === 'source-url' || key === 'source-anchor-url') {
        hasAnyMetadataComment = true
        sourceAnchorUrl = value || null
      } else if (key === 'original-quote') {
        hasAnyMetadataComment = true
        originalQuote = value || null
      } else if (key === 'section-id') {
        hasAnyMetadataComment = true
        sectionId = value || null
      }
    }
    i = endLine + 1
  }

  return {
    sourceLocation,
    sourceAnchorUrl,
    originalQuote,
    sectionId,
    hasAnyMetadataComment,
    bodyLines: lines.slice(i),
  }
}

export function validateKbDraft(markdown: string): KbDraftValidationResult {
  const errors: string[] = []
  const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')

  const { meta, bodyStartLine } = parseFrontmatter(lines, errors)

  const id = meta.id?.trim() ?? ''
  if (!id) errors.push('Frontmatter missing required field "id"')
  else {
    if (id.length > 128) errors.push(`Frontmatter "id" exceeds 128 characters (${id.length})`)
    if (/\s/.test(id)) errors.push(`Frontmatter "id" must not contain whitespace: "${id}"`)
  }

  const title = meta.title?.trim() ?? ''
  if (!title) errors.push('Frontmatter missing required field "title" (original document title)')
  else if (title.length > 255) errors.push(`Frontmatter "title" exceeds 255 characters (${title.length})`)

  const rawSourceType = meta.source_type?.trim() ?? ''
  if (!rawSourceType) {
    errors.push(`Frontmatter missing required field "source_type" (allowed: ${KB_SOURCE_TYPES.join(', ')})`)
  } else if (!(KB_SOURCE_TYPES as readonly string[]).includes(rawSourceType)) {
    errors.push(`Frontmatter invalid "source_type": "${rawSourceType}" (allowed: ${KB_SOURCE_TYPES.join(', ')})`)
  }

  const sourceUrl = meta.source_url?.trim() || null
  const owner = meta.owner?.trim() || null
  if (owner && owner.length > 128) errors.push(`Frontmatter "owner" exceeds 128 characters (${owner.length})`)
  const sourceUpdatedAt = meta.source_updated_at?.trim() || null
  if (sourceUpdatedAt && sourceUpdatedAt.length > 64) {
    errors.push(`Frontmatter "source_updated_at" exceeds 64 characters (${sourceUpdatedAt.length})`)
  }

  // Extract ## and ### sections (ignoring fenced code blocks)
  const rawSections: RawSection[] = []
  let current: RawSection | null = null
  let fence: string | null = null

  for (let i = bodyStartLine; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      if (!fence) fence = marker
      else if (fence === marker && trimmed === fenceMatch[1]) fence = null
      if (current) current.lines.push(line)
      continue
    }
    if (!fence) {
      const headingMatch = /^(#{2,3})\s+(.+?)\s*#*$/.exec(line)
      if (headingMatch) {
        current = {
          level: headingMatch[1].length as 2 | 3,
          heading: headingMatch[2].trim(),
          headingLine: i + 1,
          lines: [],
        }
        rawSections.push(current)
        continue
      }
    }
    if (current) current.lines.push(line)
  }

  const sections: KbSectionInput[] = []
  const seenIds = new Set<string>()
  const effectiveDocId = id || 'doc'

  for (let idx = 0; idx < rawSections.length; idx++) {
    const raw = rawSections[idx]
    const parsed = parseLeadingSectionComments(raw.lines)
    const content = stripNonCodeHtmlComments(parsed.bodyLines.join('\n'))

    // Allow a pure chapter grouping `## ` heading with no metadata and no body text
    // when immediately followed by a `### ` subsection heading.
    const next = rawSections[idx + 1]
    if (raw.level === 2 && !parsed.hasAnyMetadataComment && content === '' && next?.level === 3) {
      continue
    }

    const sortOrder = sections.length + 1
    const label = `Section "${raw.heading}" (line ${raw.headingLine})`

    if (!raw.heading) errors.push(`Line ${raw.headingLine}: section heading is empty`)
    else if (raw.heading.length > 255) {
      errors.push(`${label}: heading exceeds 255 characters (${raw.heading.length})`)
    }

    if (!parsed.sourceLocation) {
      errors.push(`${label}: missing required "<!-- source-location: ... -->" comment`)
    } else if (parsed.sourceLocation.length > 255) {
      errors.push(`${label}: source-location exceeds 255 characters (${parsed.sourceLocation.length})`)
    }

    if (!content) {
      errors.push(`${label}: section body content is empty`)
    }

    const sectionId = parsed.sectionId ?? `${effectiveDocId}:s${String(sortOrder).padStart(3, '0')}`
    if (sectionId.length > 128) {
      errors.push(`${label}: section-id exceeds 128 characters (${sectionId.length})`)
    }
    if (/\s/.test(sectionId)) {
      errors.push(`${label}: section-id must not contain whitespace ("${sectionId}")`)
    }
    if (seenIds.has(sectionId)) {
      errors.push(`${label}: duplicate section-id "${sectionId}"`)
    } else {
      seenIds.add(sectionId)
    }

    sections.push({
      id: sectionId,
      heading: raw.heading,
      sourceLocation: parsed.sourceLocation ?? '',
      sourceAnchorUrl: parsed.sourceAnchorUrl,
      originalQuote: parsed.originalQuote,
      content,
      sortOrder,
    })
  }

  if (sections.length === 0) {
    errors.push('Document must contain at least one "## " or "### " section with "<!-- source-location: ... -->"')
  }

  if (errors.length > 0) return { ok: false, errors }

  return {
    ok: true,
    draft: {
      id,
      title,
      sourceType: rawSourceType as KbSourceType,
      sourceUrl,
      owner,
      sourceUpdatedAt,
      sections,
    },
  }
}

export function parseKbDraft(markdown: string): KbDocumentInput {
  const result = validateKbDraft(markdown)
  if (!result.ok) throw new KbDraftValidationError(result.errors)
  return result.draft
}
