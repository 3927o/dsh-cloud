/**
 * Knowledge Base management CLI.
 *
 * Usage:
 *   node maintenance/kb.ts validate <markdown-file>
 *   node maintenance/kb.ts import <markdown-file>
 *   node maintenance/kb.ts list [--all]
 *   node maintenance/kb.ts archive <doc-id>
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadEnvironment, openKbDatabase, type DatabaseConfig } from './database.ts'
import { KbRepository } from './repository.ts'
import { parseKbDraft, validateKbDraft } from '../kb/parser.ts'

loadEnvironment()

function formatDbTarget(config: DatabaseConfig): string {
  return config.type === 'sqlite' ? `sqlite:${config.path}` : `${config.type}`
}

function usage(): void {
  console.error(
    [
      'Usage:',
      '  node maintenance/kb.ts validate <markdown-file>',
      '  node maintenance/kb.ts import <markdown-file>',
      '  node maintenance/kb.ts list [--all]',
      '  node maintenance/kb.ts archive <doc-id>',
    ].join('\n'),
  )
}

function readDraftFile(fileArg: string | undefined): { filePath: string; markdown: string } {
  if (!fileArg) {
    console.error('Error: missing <markdown-file> argument.')
    usage()
    process.exit(1)
  }
  const filePath = resolve(fileArg)
  const markdown = readFileSync(filePath, 'utf8')
  return { filePath, markdown }
}

const [, , command, ...rest] = process.argv

if (!command || command === '-h' || command === '--help') {
  usage()
  process.exit(command ? 0 : 1)
}

if (command === 'validate') {
  const { filePath, markdown } = readDraftFile(rest[0])
  const result = validateKbDraft(markdown)
  if (!result.ok) {
    console.error(`INVALID ${filePath} (${result.errors.length} error${result.errors.length === 1 ? '' : 's'}):`)
    for (const err of result.errors) console.error(`  - ${err}`)
    process.exit(1)
  }
  const { draft } = result
  console.log(`VALID ${filePath}`)
  console.log(`  id: ${draft.id}`)
  console.log(`  title: ${draft.title}`)
  console.log(`  source_type: ${draft.sourceType}`)
  if (draft.owner) console.log(`  owner: ${draft.owner}`)
  if (draft.sourceUpdatedAt) console.log(`  source_updated_at: ${draft.sourceUpdatedAt}`)
  if (draft.sourceUrl) console.log(`  source_url: ${draft.sourceUrl}`)
  console.log(`  sections: ${draft.sections.length}`)
  for (const sec of draft.sections) {
    console.log(`    [${sec.id}] ${sec.heading}  (${sec.sourceLocation})`)
  }
} else if (command === 'import') {
  const { filePath, markdown } = readDraftFile(rest[0])
  const draft = parseKbDraft(markdown)
  const { config, db } = await openKbDatabase()
  try {
    const repo = new KbRepository(db)
    const { docId, sectionCount } = await repo.upsertDocument(draft)
    console.log(`IMPORTED ${docId} ("${draft.title}", ${sectionCount} sections) from ${filePath} -> ${formatDbTarget(config)}`)
  } finally {
    await db.destroy()
  }
} else if (command === 'list') {
  const includeArchived = rest.includes('--all') || rest.includes('--archived')
  const { config, db } = await openKbDatabase()
  try {
    const repo = new KbRepository(db)
    const docs = await repo.listDocs(includeArchived)
    console.log(`KB (${formatDbTarget(config)}): ${docs.length} document${docs.length === 1 ? '' : 's'}`)
    for (const doc of docs) {
      const meta = [
        doc.sourceType,
        doc.status,
        doc.owner ? `owner=${doc.owner}` : null,
        doc.sourceUpdatedAt ? `updated=${doc.sourceUpdatedAt}` : null,
        `${doc.sections.length} sections`,
      ]
        .filter(Boolean)
        .join(', ')
      console.log(`- ${doc.docId} | ${doc.docTitle} (${meta})`)
      for (const sec of doc.sections) {
        console.log(`    [${sec.sectionId}] ${sec.heading} — ${sec.sourceLocation}`)
      }
    }
  } finally {
    await db.destroy()
  }
} else if (command === 'archive') {
  const docId = rest[0]
  if (!docId) {
    console.error('Error: missing <doc-id> argument.')
    usage()
    process.exit(1)
  }
  const { config, db } = await openKbDatabase()
  try {
    const repo = new KbRepository(db)
    const archived = await repo.archiveDocument(docId)
    if (!archived) {
      console.error(`NOT FOUND: document "${docId}" does not exist in ${formatDbTarget(config)}`)
      process.exit(1)
    }
    console.log(`ARCHIVED ${docId} in ${formatDbTarget(config)}`)
  } finally {
    await db.destroy()
  }
} else {
  console.error(`Unknown command: ${command}`)
  usage()
  process.exit(1)
}
