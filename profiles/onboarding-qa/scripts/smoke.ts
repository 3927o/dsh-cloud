/**
 * End-to-end smoke test for the Onboarding QA profile & decoupled Knowledge Base:
 *  - Validates `parseKbDraft` / `validateKbDraft` (valid + missing `source-location` rejection)
 *  - Boots `profiles/onboarding-qa` through `dsh-cloud`'s real `AgentRuntime` with a dummy DEEPSEEK_API_KEY
 *  - Verifies `DatabaseSessionPersistence`, DeepSeek official adapter (`deepseek-official` / `deepseek-chat`),
 *    and KB tools (`kb_list_docs`, `kb_search`, `kb_read_section`)
 *  - Invokes all 3 tools and checks dual-layer original-document traceability (model text + `presentationMeta`)
 *  - Verifies zero-cache hot updates and archive exclusion without restarting `AgentRuntime`
 *  - Runs read-only `maintenance/kb.ts validate` against local drafts in `data/kb-drafts/` when present
 *
 *   npm run smoke --prefix profiles/onboarding-qa
 */
import { randomBytes } from 'node:crypto'
import { PlatformStore, SecretBox } from '@dsh-cloud/platform'
import { businessModels } from '@dsh-cloud/database'
import { createDatabase } from '@dsh-cloud/database-client'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { DatabaseConfig } from '@dsh-cloud/database-client'
import { KbDraftValidationError, parseKbDraft, validateKbDraft } from '../kb/parser.ts'
import { KbRepository } from '../maintenance/repository.ts'
import { openKbDatabase } from '../maintenance/database.ts'
import DatabaseSessionPersistence from '../../../apps/agent-worker/plugins/session-persistence-database/index.ts'
import { AgentRuntime } from '../../../apps/agent-worker/runtime/index.ts'

interface KbCitation {
  docId: string
  title: string
  sourceType: string
  sourceLocation: string
  sourceUrl: string | null
  originalQuote: string | null
  owner: string | null
  sourceUpdatedAt: string | null
}

interface CitationMeta {
  citations?: KbCitation[]
}

interface ToolResultLike {
  isError: boolean
  content: Array<{ type: string; text?: string }>
  meta?: unknown
}

interface ToolsServiceLike {
  getAll(): readonly { name: string }[]
  execute(input: {
    calls: readonly { type: 'tool-call'; id: ToolCallId; name: string; arguments: string }[]
    signal: AbortSignal
  }): Promise<{ results: readonly { callId: ToolCallId; result: ToolResultLike }[] }>
}

const rootDir = resolve(import.meta.dirname, '../../..')
const profileDir = resolve(import.meta.dirname, '..')
const tempDir = mkdtempSync(join(tmpdir(), 'dsh-cloud-onboarding-smoke-'))
const kbDbPath = join(tempDir, 'kb.sqlite')
const sessionDbPath = join(tempDir, 'sessions.sqlite')
// Use only a disposable database when exercising the same smoke flow on PostgreSQL.
const kbDbConfig: DatabaseConfig = process.env.ONBOARDING_SMOKE_DATABASE_URL
  ? { type: 'postgres', url: process.env.ONBOARDING_SMOKE_DATABASE_URL }
  : { type: 'sqlite', path: kbDbPath }
const sessionDbConfig: DatabaseConfig = { type: 'sqlite', path: sessionDbPath }

const failures: string[] = []
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`)
  if (!ok) failures.push(label)
}

const SYNTHETIC_HANDBOOK_V1 = `---
id: synthetic-handbook
title: 新人入职测试手册（示例）
source_type: docx
source_url: https://docs.example.invalid/handbook
owner: 人事行政部（示例）
source_updated_at: 2026-01-15
---

# 新人入职测试手册（示例）

## 考勤与补卡规则
<!-- section-id: synthetic-handbook:attendance -->
<!-- source-location: 第二章 > 2.1 考勤打卡 -->
<!-- source-url: https://docs.example.invalid/handbook#sec-2-1 -->
<!-- original-quote: 每日需完成上下班两次考勤打卡，漏打卡须在三个工作日内提交补卡申请。 -->

工作时间为周一至周五 09:30 - 18:30，午休 12:00 - 13:30。
若忘记考勤打卡，须在三个工作日内于审批系统提交补卡申请并由直属主管审批。

## 试用期转正流程
<!-- section-id: synthetic-handbook:probation -->
<!-- source-location: 第三章 > 3.1 试用期与转正 -->
<!-- original-quote: 新员工试用期一般为三个月，提前两周发起转正评估。 -->

新员工入职后试用期通常为三个月，需在到期前两周提交转正总结并发起答辩评估。
`

const SYNTHETIC_HANDBOOK_V2 = `---
id: synthetic-handbook
title: 新人入职测试手册（示例）
source_type: docx
source_url: https://docs.example.invalid/handbook
owner: 人事行政部（示例）
source_updated_at: 2026-06-01
---

## 考勤与补卡规则（修订版）
<!-- section-id: synthetic-handbook:attendance -->
<!-- source-location: 第二章 > 2.1 考勤打卡（2026修订版） -->
<!-- source-url: https://docs.example.invalid/handbook#sec-2-1-rev2 -->
<!-- original-quote: 实行弹性考勤窗口，09:00至10:00之间打卡均视为正常出勤。 -->

公司实行弹性考勤窗口，员工在 09:00 至 10:00 之间完成上班打卡并满工时即视为正常出勤。
补卡申请时限调整为五个工作日内提交。
`

const SYNTHETIC_BENEFITS = `---
id: synthetic-benefits
title: 员工福利说明（示例）
source_type: pptx
source_url: https://docs.example.invalid/benefits
owner: 人事行政部（示例）
source_updated_at: 2026-02-01
---

## 年度体检福利
<!-- section-id: synthetic-benefits:health -->
<!-- source-location: 第 5 页 - 员工福利与年度体检 -->
<!-- original-quote: 转正员工每年享有一次公司统一组织的年度健康体检。 -->

已转正员工每年可参与公司统一安排的年度健康体检，未参加不折现。
`

const INVALID_MISSING_LOCATION = `---
id: invalid-doc
title: 缺少原文档位置的示例
source_type: docx
---

## 未标注位置的章节
这段内容没有提供 source-location 注释，应当被校验拒绝。
`

function renderText(result: ToolResultLike): string {
  return result.content.map(block => (block.type === 'text' ? (block.text ?? '') : '')).join('\n')
}

function extractCitations(result: ToolResultLike): KbCitation[] {
  const meta = result.meta as CitationMeta | undefined
  return Array.isArray(meta?.citations) ? meta.citations : []
}

let callCounter = 0
async function invokeTool(tools: ToolsServiceLike, name: string, args: Record<string, unknown>): Promise<ToolResultLike> {
  const callId = ToolCallId(`smoke_call_${++callCounter}`)
  const batch = await tools.execute({
    calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
  })
  const entry = batch.results[0]
  if (!entry || entry.callId !== callId) {
    throw new Error(`Missing tool result for ${name} (${callId})`)
  }
  return entry.result
}

const { db: kbDb } = await openKbDatabase(kbDbConfig)
const platformDb = await createDatabase(sessionDbConfig, businessModels(sessionDbConfig))
const store = new PlatformStore(platformDb, new SecretBox(randomBytes(32).toString('base64')))
const agent = await store.createAgent('onboarding')
let runtime: AgentRuntime | undefined

try {
  // 1. Parser & validation tests
  const invalidCheck = validateKbDraft(INVALID_MISSING_LOCATION)
  check(
    !invalidCheck.ok && invalidCheck.errors.some(err => err.includes('source-location')),
    'validateKbDraft rejects section missing source-location',
  )
  let threwValidationError = false
  try {
    parseKbDraft(INVALID_MISSING_LOCATION)
  } catch (error) {
    threwValidationError = error instanceof KbDraftValidationError
  }
  check(threwValidationError, 'parseKbDraft throws KbDraftValidationError on missing source-location')

  const handbookV1 = parseKbDraft(SYNTHETIC_HANDBOOK_V1)
  const benefitsDoc = parseKbDraft(SYNTHETIC_BENEFITS)
  check(handbookV1.id === 'synthetic-handbook' && handbookV1.sections.length === 2, 'parseKbDraft parses valid synthetic handbook (2 sections)')

  const repo = new KbRepository(kbDb)
  const upserted1 = await repo.upsertDocument(handbookV1)
  const upserted2 = await repo.upsertDocument(benefitsDoc)
  check(upserted1.sectionCount === 2 && upserted2.sectionCount === 1, 'KbRepository.upsertDocument stores synthetic documents')

  // 2. Boot profiles/onboarding-qa through AgentRuntime
  await store.setCredential(agent.id, 'DEEPSEEK_API_KEY', 'sk-dummy-onboarding-smoke-key')
  await store.setDatabase(agent.id, 'kb', kbDbConfig, true)
  runtime = new AgentRuntime({ profileDir, sessionDatabase: sessionDbConfig, store, agentId: agent.id, slots: { kb: { readonly: true } } })
  await runtime.init()

  const persistence = runtime.context.get('sessionPersistence')
  check(persistence instanceof DatabaseSessionPersistence, 'AgentRuntime mounts DatabaseSessionPersistence')

  const llm = runtime.context.get('llm')
  const providers = llm?.listProviders() ?? []
  check(
    providers.some(provider => provider.id === 'deepseek-official'),
    `DeepSeek official adapter registered (${providers.map(p => p.id).join(', ')})`,
  )
  const resolvedModel = await llm?.resolveModelInfo('deepseek-official', 'deepseek-chat')
  check(
    resolvedModel?.provider === 'deepseek-official' && resolvedModel?.id === 'deepseek-chat',
    'DeepSeek model deepseek-official/deepseek-chat resolves cleanly',
  )
  const defaultModel = runtime.context.get('agentDefaultModel') as { currentSelection(): { provider: string; model: string } } | undefined
  const selection = defaultModel?.currentSelection()
  check(
    selection?.provider === 'deepseek-official' && selection?.model === 'deepseek-chat',
    `agent-default-model selects ${selection?.provider}/${selection?.model}`,
  )

  const tools = runtime.context.get('tools') as ToolsServiceLike | undefined
  const toolNames = (tools?.getAll() ?? []).map(tool => tool.name)
  check(
    toolNames.includes('kb_list_docs') && toolNames.includes('kb_search') && toolNames.includes('kb_read_section'),
    `KB tools registered (${toolNames.join(', ')})`,
  )
  if (!tools) throw new Error('Tools service unavailable on AgentRuntime')

  // 3. Direct tool invocation & dual-layer traceability checks
  const listRes = await invokeTool(tools, 'kb_list_docs', {})
  const listText = renderText(listRes)
  const listCitations = extractCitations(listRes)
  check(
    !listRes.isError &&
      listText.includes('新人入职测试手册（示例）') &&
      listText.includes('第二章 > 2.1 考勤打卡') &&
      listText.includes('https://docs.example.invalid/handbook') &&
      !listText.includes('.draft.md'),
    'kb_list_docs returns active docs & original locations in text (no draft filenames)',
  )
  check(
    listCitations.length === 2 &&
      listCitations.some(c => c.docId === 'synthetic-handbook' && c.title === '新人入职测试手册（示例）' && c.owner === '人事行政部（示例）' && c.sourceUpdatedAt === '2026-01-15'),
    'kb_list_docs populates presentationMeta.citations with original-doc metadata',
  )

  const searchRes = await invokeTool(tools, 'kb_search', { query: '考勤打卡 补卡' })
  const searchText = renderText(searchRes)
  const searchCitations = extractCitations(searchRes)
  check(
    !searchRes.isError &&
      searchText.includes('新人入职测试手册（示例）') &&
      searchText.includes('第二章 > 2.1 考勤打卡') &&
      searchText.includes('https://docs.example.invalid/handbook#sec-2-1') &&
      searchText.includes('每日需完成上下班两次考勤打卡，漏打卡须在三个工作日内提交补卡申请。'),
    'kb_search returns original title, sourceLocation, sourceUrl, and originalQuote in text',
  )
  const topHitCitation = searchCitations[0]
  check(
    topHitCitation?.docId === 'synthetic-handbook' &&
      topHitCitation?.title === '新人入职测试手册（示例）' &&
      topHitCitation?.sourceLocation === '第二章 > 2.1 考勤打卡' &&
      topHitCitation?.sourceUrl === 'https://docs.example.invalid/handbook#sec-2-1' &&
      topHitCitation?.originalQuote === '每日需完成上下班两次考勤打卡，漏打卡须在三个工作日内提交补卡申请。' &&
      topHitCitation?.owner === '人事行政部（示例）' &&
      topHitCitation?.sourceUpdatedAt === '2026-01-15',
    'kb_search populates presentationMeta.citations with full original-doc traceability',
  )

  const readRes = await invokeTool(tools, 'kb_read_section', {
    docId: 'synthetic-handbook',
    sectionId: 'synthetic-handbook:attendance',
  })
  const readText = renderText(readRes)
  const readCitations = extractCitations(readRes)
  check(
    !readRes.isError &&
      readText.includes('09:30 - 18:30') &&
      readText.includes('第二章 > 2.1 考勤打卡') &&
      readText.includes('https://docs.example.invalid/handbook#sec-2-1') &&
      readText.includes('每日需完成上下班两次考勤打卡'),
    'kb_read_section returns full section content and original traceability in text',
  )
  check(
    readCitations.length === 1 &&
      readCitations[0].title === '新人入职测试手册（示例）' &&
      readCitations[0].sourceLocation === '第二章 > 2.1 考勤打卡' &&
      readCitations[0].sourceUrl === 'https://docs.example.invalid/handbook#sec-2-1' &&
      readCitations[0].originalQuote === '每日需完成上下班两次考勤打卡，漏打卡须在三个工作日内提交补卡申请。',
    'kb_read_section populates presentationMeta.citations accurately',
  )

  // 4. Hot-update without restart (zero cache)
  await repo.upsertDocument(parseKbDraft(SYNTHETIC_HANDBOOK_V2))

  const hotSearchRes = await invokeTool(tools, 'kb_search', { query: '弹性考勤窗口' })
  const hotSearchText = renderText(hotSearchRes)
  const hotSearchCitations = extractCitations(hotSearchRes)
  check(
    !hotSearchRes.isError &&
      hotSearchText.includes('第二章 > 2.1 考勤打卡（2026修订版）') &&
      hotSearchText.includes('https://docs.example.invalid/handbook#sec-2-1-rev2') &&
      hotSearchText.includes('09:00 至 10:00') &&
      hotSearchCitations[0]?.sourceLocation === '第二章 > 2.1 考勤打卡（2026修订版）' &&
      hotSearchCitations[0]?.sourceUrl === 'https://docs.example.invalid/handbook#sec-2-1-rev2' &&
      hotSearchCitations[0]?.sourceUpdatedAt === '2026-06-01',
    'hot-update without restart: kb_search immediately sees updated content & location',
  )

  const hotReadRes = await invokeTool(tools, 'kb_read_section', {
    docId: 'synthetic-handbook',
    sectionId: 'synthetic-handbook:attendance',
  })
  const hotReadText = renderText(hotReadRes)
  const hotReadCitations = extractCitations(hotReadRes)
  check(
    !hotReadRes.isError &&
      hotReadText.includes('五个工作日内提交') &&
      hotReadText.includes('第二章 > 2.1 考勤打卡（2026修订版）') &&
      hotReadCitations[0]?.originalQuote === '实行弹性考勤窗口，09:00至10:00之间打卡均视为正常出勤。',
    'hot-update without restart: kb_read_section immediately sees updated content & quote',
  )

  // 5. Archive test (zero cache, immediate exclusion)
  const archived = await repo.archiveDocument('synthetic-handbook')
  check(archived, 'KbRepository.archiveDocument archives synthetic-handbook')

  const afterArchiveList = await invokeTool(tools, 'kb_list_docs', {})
  const afterArchiveListCitations = extractCitations(afterArchiveList)
  check(
    !renderText(afterArchiveList).includes('synthetic-handbook') &&
      afterArchiveListCitations.length === 1 &&
      afterArchiveListCitations[0].docId === 'synthetic-benefits',
    'archive test: archived doc immediately disappears from kb_list_docs',
  )

  const afterArchiveSearch = await invokeTool(tools, 'kb_search', { query: '弹性考勤窗口' })
  check(
    extractCitations(afterArchiveSearch).length === 0 && !renderText(afterArchiveSearch).includes('synthetic-handbook'),
    'archive test: archived doc immediately disappears from kb_search',
  )

  const afterArchiveRead = await invokeTool(tools, 'kb_read_section', { docId: 'synthetic-handbook' })
  check(
    extractCitations(afterArchiveRead).length === 0 && renderText(afterArchiveRead).includes('未找到'),
    'archive test: archived doc is not readable via kb_read_section',
  )

  // 6. Read-only validation of local real drafts in data/kb-drafts/ (if present)
  const realDrafts = [
    resolve(rootDir, 'data/kb-drafts/onboarding-training.draft.md'),
    resolve(rootDir, 'data/kb-drafts/company-rules-2026.draft.md'),
  ]
  for (const draftPath of realDrafts) {
    const label = basename(draftPath)
    if (!existsSync(draftPath)) {
      console.log(`SKIP validate real draft ${label} (not present locally)`)
      continue
    }
    const output = execFileSync(process.execPath, [resolve(profileDir, 'maintenance/kb.ts'), 'validate', draftPath], {
      cwd: rootDir,
      encoding: 'utf8',
    })
    const sectionMatch = /sections:\s*(\d+)/.exec(output)
    check(
      output.startsWith('VALID ') && Number(sectionMatch?.[1] ?? 0) > 0,
      `maintenance/kb.ts validate ${label} (${sectionMatch?.[1] ?? 0} sections)`,
    )
  }
} finally {
  if (runtime) await runtime.dispose()
  await platformDb.close()
  await kbDb.destroy()
  rmSync(tempDir, { recursive: true, force: true })
}

console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall onboarding smoke checks passed')
process.exitCode = failures.length ? 1 : 0
