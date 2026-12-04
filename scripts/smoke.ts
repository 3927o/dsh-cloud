/**
 * End-to-end check without Redis: two runs of one session through the real run handler,
 * runtime and database persistence, on a throwaway SQLite file.
 *   node scripts/smoke.ts [profileDir]
 */
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { businessModels, RunRepository } from '@dsh-cloud/database'
import { createDatabase, type DatabaseConfig } from '@dsh-cloud/database-client'
import { AgentRunHandler } from '../apps/agent-worker/run-handler.ts'
import { AgentRuntime } from '../apps/agent-worker/runtime/index.ts'

const profileDir = resolve(process.argv[2] ?? join(import.meta.dirname, '../examples/echo-agent'))
const dir = mkdtempSync(join(tmpdir(), 'dsh-cloud-smoke-'))
const config: DatabaseConfig = { type: 'sqlite', path: join(dir, 'smoke.sqlite') }
const db = await createDatabase(config, businessModels(config))
const runtime = new AgentRuntime({ profileDir, sessionDatabase: config })
const failures: string[] = []
const check = (ok: boolean, label: string) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failures.push(label) }

try {
  await runtime.init()
  const handler = new AgentRunHandler(db, runtime)
  const sessionId = randomUUID()
  for (const input of ['hello', 'second turn']) {
    const runId = randomUUID()
    await db.transaction(manager => new RunRepository(manager).create({ id: runId, sessionId, requestId: randomUUID(), input }))
    await handler.execute(runId, new AbortController().signal)
    const { run, events } = await db.read(async manager => {
      const runs = new RunRepository(manager)
      return { run: (await runs.find(runId))!, events: await runs.eventsAfter(runId, 0, 1000) }
    })
    const types = events.map(value => value.event.type === 'session.event' ? (value.event.data as { type: string }).type : value.event.type)
    console.log(`\nrun "${input}" → ${run.status}${run.error ? ` (${run.error})` : ''}, ${events.length} events`)
    console.log('  ' + [...new Set(types)].join(', '))
    const reply = events.flatMap(value => {
      const data = value.event.type === 'session.event' ? value.event.data as { type: string; data: { message: { content: { type: string; text?: string }[] } } } : undefined
      return data?.type === 'assistant/message' ? data.data.message.content.map(block => block.text ?? '') : []
    }).join('')
    check(run.status === 'completed', `${input}: completed`)
    check(reply === `echo: ${input}`, `${input}: reply "${reply}"`)
    check(events.at(0)?.event.type === 'run.started' && events.at(-1)?.event.type === 'run.completed', `${input}: run.started … run.completed`)
    check(events.every((value, index) => value.sequence === index + 1), `${input}: contiguous sequence`)
    check(types.includes('assistant.stream'), `${input}: live stream frames recorded`)
  }
  const stored = await runtime.context.get('sessionPersistence')!.stat(sessionId as never)
  check((stored?.eventCount ?? 0) > 0, `session persisted in database (${stored?.eventCount} events)`)
  const busy = randomUUID()
  const blocker = randomUUID()
  await db.transaction(async manager => {
    const runs = new RunRepository(manager)
    await runs.create({ id: blocker, sessionId, requestId: randomUUID(), input: 'x' })
    await runs.start(blocker, 'other-worker')
    await runs.create({ id: busy, sessionId, requestId: randomUUID(), input: 'y' })
  })
  await handler.execute(busy, new AbortController().signal)
  const rejected = await db.read(manager => new RunRepository(manager).find(busy))
  check(rejected?.status === 'failed' && !!rejected.error?.startsWith('SESSION_BUSY'), 'busy session rejected')
} finally {
  await runtime.dispose()
  await db.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed')
process.exitCode = failures.length ? 1 : 0
