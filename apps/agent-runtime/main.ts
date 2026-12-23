import { once } from 'node:events'
import { WebSocket } from 'ws'
import type { AgentExecution } from '@dsh-cloud/contracts'
import { CredentialChannel } from '@dsh-cloud/runtime/channel'
import type { RuntimeMessage, WorkerMessage } from '@dsh-cloud/contracts/runtime'
import { AgentRuntime } from './runtime/index.ts'

const socket = new WebSocket(process.env.RUNTIME_CALLBACK_URL!, {
  headers: { authorization: 'Bearer ' + process.env.RUNTIME_TOKEN }, perMessageDeflate: false,
})
delete process.env.RUNTIME_CALLBACK_URL
delete process.env.RUNTIME_TOKEN

const running = new Map<string, { controller: AbortController; done: Promise<void> }>()
function send(message: RuntimeMessage) {
  if (socket.readyState !== WebSocket.OPEN) throw new Error('Worker disconnected')
  socket.send(JSON.stringify(message))
}
const channel = new CredentialChannel(send)
socket.once('close', () => channel.close())
socket.on('message', data => {
  const message: WorkerMessage = JSON.parse(data.toString())
  if ('id' in message) return channel.receive(message)
  if (message.type === 'run.cancel') return running.get(message.runId)?.controller.abort()
  const controller = new AbortController()
  const { run } = message
  const done = execute(run, controller.signal).finally(() => running.delete(run.id))
  running.set(run.id, { controller, done })
})
const runtime = new AgentRuntime({ profileDir: process.cwd(), credentials: channel.credentials })

async function execute(run: AgentExecution, signal: AbortSignal) {
  const runId = run.id
  try {
    const status = await runtime.execute(run, signal, event => send({ type: 'run.event', runId, event }))
    send({ type: 'run.end', runId, status })
  } catch (error) {
    if (socket.readyState === WebSocket.OPEN) {
      send({ type: 'run.error', runId, error: error instanceof Error ? error.message : String(error) })
    }
  }
}

const disconnected = new Promise<void>(resolve => socket.once('close', () => {
  // The Worker may have been killed and can no longer enforce its shutdown deadline.
  setTimeout(() => process.exit(1), 30_000).unref()
  for (const run of running.values()) run.controller.abort()
  resolve()
}))
socket.on('error', () => socket.terminate())
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => socket.terminate())

try {
  await once(socket, 'open')
  await runtime.init()
  send({ type: 'ready' })
  await disconnected
  await Promise.all([...running.values()].map(run => run.done))
} finally {
  socket.terminate()
  await runtime.dispose()
}
