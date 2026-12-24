import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import type { Inventory, ToolReply } from '@dsh-cloud/contracts/workbench'
import { join } from 'node:path'
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { RuntimeCore } from '@dsh-cloud/runtime'
import { CredentialChannel } from '@dsh-cloud/runtime/channel'
import type { AgentExecution } from '@dsh-cloud/contracts'
import type { RuntimeMessage, WorkerMessage } from '@dsh-cloud/contracts/runtime'

export type FromHost = WorkerMessage | { type: 'shutdown' }
  | { type: 'tool'; request: string; name: string; args: Record<string, unknown> }
export type FromRuntime = Exclude<RuntimeMessage, { type: 'ready' }> | { type: 'boot.error'; error: string }
  | { type: 'inventory'; inventory: Inventory }
  | { type: 'tool.result'; request: string; reply: ToolReply }
const send = (message: FromRuntime) => process.send!(message)
const channel = new CredentialChannel(send)
const runtime = new RuntimeCore({
  profileDir: process.cwd(),
  installAnchor: join(import.meta.dirname, 'package.json'),
  credentials: channel.credentials,
  async mountPersistence(ctx) {
    await ctx.plugin(jsonl, { root: join(process.cwd(), '.dsh-cloud/sessions') })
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
  process.exit()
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
