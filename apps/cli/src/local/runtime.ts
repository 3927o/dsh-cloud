import type { Fiber } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import type { Inventory, ToolReply } from '@dsh-cloud/contracts/workbench'
import { existsSync, realpathSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { basename, dirname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { RuntimeCore } from '@dsh-cloud/runtime'
import { CredentialChannel } from '@dsh-cloud/runtime/channel'
import type { AgentExecution } from '@dsh-cloud/contracts'
import type { RuntimeMessage, WorkerMessage } from '@dsh-cloud/contracts/runtime'

export type FromHost = WorkerMessage | { type: 'shutdown' }
  | { type: 'tool'; request: string; name: string; args: Record<string, unknown> }
export type FromRuntime = Exclude<RuntimeMessage, { type: 'ready' }> | { type: 'boot.error'; error: string }
  | { type: 'disposed' }
  | { type: 'dependency'; file: string }
  | { type: 'inventory'; inventory: Inventory }
  | { type: 'tool.result'; request: string; reply: ToolReply }
const send = (message: FromRuntime) => process.send!(message)

const project = process.cwd()
const prefix = pathToFileURL(project + sep).href

function trackDependency(url: string) {
  if (url.startsWith(prefix) && !url.includes('/node_modules/')) {
    send({ type: 'dependency', file: relative(project, fileURLToPath(url)) })
  }
}

// Cordis reads includes outside the module loader. Resolve the directory even if the file is missing.
function trackInclude({ entry }: Fiber) {
  const tree = entry?.subtree
  if (!tree || !('filename' in tree) || typeof tree.filename !== 'string') return
  const dir = dirname(tree.filename)
  const file = existsSync(dir) ? join(realpathSync(dir), basename(tree.filename)) : tree.filename
  trackDependency(pathToFileURL(file).href)
}

registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context) }
    catch (error) {
      // Missing imports never reach load, including on the first boot.
      const { code, url } = error as NodeJS.ErrnoException & { url?: string }
      if (code === 'ERR_MODULE_NOT_FOUND' && url) trackDependency(url)
      throw error
    }
  },
  load(url, context, next) {
    trackDependency(url)
    return next(url, context)
  },
})

const channel = new CredentialChannel(send)
const runtime = new RuntimeCore({
  profileDir: project,
  installAnchor: join(import.meta.dirname, 'package.json'),
  credentials: channel.credentials,
  async mountPersistence(ctx) {
    ctx.on('internal/status', trackInclude)
    await ctx.plugin(jsonl, { root: join(project, '.dsh-cloud/sessions') })
  },
  onLog: (level, message) => console.error(level, message),
})
const runs = new Map<string, AbortController>()
async function execute(run: AgentExecution) {
  const runId = run.id
  const controller = new AbortController()
  runs.set(runId, controller)
  try {
    const status = await runtime.execute(run, controller.signal, event => send({ type: 'run.event', runId, event }))
    send({ type: 'run.end', runId, status })
  } catch (error) {
    if (controller.signal.aborted) send({ type: 'run.end', runId, status: 'cancelled' })
    else send({ type: 'run.error', runId, error: (error as Error).message })
  } finally { runs.delete(runId) }
}

async function testTool({ name, args, request }: Extract<FromHost, { type: 'tool' }>) {
  const start = Date.now()
  try {
    const { results } = await runtime.context.tools.execute({
      calls: [{ type: 'tool-call', id: ToolCallId(request), name, arguments: JSON.stringify(args) }],
      signal: new AbortController().signal,
    })
    send({ type: 'tool.result', request, reply: { duration: Date.now() - start, result: results[0].result } })
  } catch (error) {
    send({ type: 'tool.result', request, reply: { duration: Date.now() - start, error: (error as Error).stack ?? String(error) } })
  }
}

process.once('disconnect', () => process.exit())
process.on('message', async (message: FromHost) => {
  if (message.type === 'tool') return testTool(message)
  if ('id' in message) return channel.receive(message)
  if (message.type === 'run.cancel') return runs.get(message.runId)?.abort()
  if (message.type === 'run.start') return execute(message.run)
  channel.close()
  await runtime.dispose()
  // Windows taskkill needs the parent alive to identify its descendants.
  if (process.platform === 'win32') send({ type: 'disposed' })
  else process.exit()
})
try {
  await runtime.init()
  const { tools, loader } = runtime.context
  send({ type: 'inventory', inventory: {
    plugins: Array.from(loader.entries(), entry => ({
      id: entry.options.id, name: entry.options.name, disabled: entry.disabled,
      dependencies: Object.keys(entry.fiber?.inject ?? {}),
    })),
    tools: tools.getAll().map(tool => projectToolSchema(tool, true)),
  } })
} catch (error) {
  send({ type: 'boot.error', error: (error as Error).stack ?? String(error) })
}
