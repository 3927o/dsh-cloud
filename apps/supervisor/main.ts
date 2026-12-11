import { fork, type ChildProcess } from 'node:child_process'
import { databaseConfig, loadEnvironment, platformConfig } from '@dsh-cloud/config'
import { businessModels } from '@dsh-cloud/database'
import { createDatabase } from '@dsh-cloud/database-client'
import { PlatformStore, SecretBox } from '@dsh-cloud/platform'

loadEnvironment()
const config = databaseConfig()
const db = await createDatabase(config, businessModels(config))
const store = new PlatformStore(db, new SecretBox(platformConfig().masterKey))
interface WorkerState { child: ChildProcess; exited: Promise<void>; stopping?: Promise<void> }
const workers = new Map<string, WorkerState>()
const retries = new Map<string, { failures: number; after: number }>()
let stopping = false
let polling: Promise<void> | undefined

function stopWorker(state: WorkerState, type: 'drain' | 'shutdown') {
  if (state.stopping) return state.stopping
  const deadline = setTimeout(() => state.child.kill('SIGKILL'), 30_000)
  state.stopping = state.exited.finally(() => clearTimeout(deadline))
  if (state.child.connected) state.child.send({ type })
  return state.stopping
}

async function reconcile() {
  const desired = new Map((await store.workerVersions()).map(row => [row.id, row]))
  if (stopping) return
  for (const [id, state] of workers) {
    if (!desired.has(id)) void stopWorker(state, 'drain')
  }
  for (const [id, version] of desired) {
    if (workers.has(id) || (retries.get(id)?.after ?? 0) > Date.now()) continue
    const child = fork(new URL('../agent-worker/main.ts', import.meta.url), [version.agent_id, id], { windowsHide: true, execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
    const state: WorkerState = { child, exited: new Promise(resolve => child.once('exit', () => resolve())) }
    workers.set(id, state)
    const started = Date.now()
    child.on('error', error => console.error('[Supervisor]', error))
    child.on('exit', code => {
      workers.delete(id)
      if (!stopping && !state.stopping) {
        const failures = Date.now() - started > 60_000 ? 1 : (retries.get(id)?.failures ?? 0) + 1
        const delay = Math.min(30_000, 1000 * 2 ** Math.min(failures - 1, 5))
        retries.set(id, { failures, after: Date.now() + delay })
        console.error(`[Supervisor] Worker ${id} exited ${code}; retry in ${delay}ms`)
      } else retries.delete(id)
    })
  }
}
const poll = () => polling ??= reconcile().catch(error => console.error('[Supervisor]', error)).finally(() => { polling = undefined })
const timer = setInterval(() => void poll(), 1000)
await poll()
async function close() {
  if (stopping) return
  stopping = true; clearInterval(timer)
  await polling
  await Promise.all([...workers.values()].map(state => stopWorker(state, 'shutdown')))
  await db.close()
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void close())
