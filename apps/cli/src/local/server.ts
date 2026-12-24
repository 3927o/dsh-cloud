import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { basename, join } from 'node:path'
import fastify from 'fastify'
import serve from '@fastify/static'
import { z } from 'zod'
import { requests, sessionRef, type LocalState, type WorkbenchEvent } from '@dsh-cloud/contracts/workbench'
import { readProfile } from '@dsh-cloud/platform/profiles'
import { modelCatalog } from '@dsh-cloud/platform/settings'
import { ensureLocalDirectory, installDependencies } from '../project.ts'
import { ownProject } from './owner.ts'
import { History } from './history.ts'
import { RuntimeManager } from './manager.ts'
import { LocalSettings } from './settings.ts'

const frame = (event: WorkbenchEvent) => 'data: ' + JSON.stringify(event) + '\n\n'

function openBrowser(url: string) {
  const [command, ...args] = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32'
    ? ['rundll32', 'url.dll,FileProtocolHandler', url] : ['xdg-open', url]
  const child = spawn(command, args, { stdio: 'ignore', detached: true })
  const failed = () => console.warn('无法自动打开浏览器，请访问 ' + url)
  child.on('error', failed)
  child.on('exit', code => { if (code) failed() })
  child.unref()
}

export async function dev(dir: string) {
  await readProfile(dir)
  await ensureLocalDirectory(dir)
  const data = join(dir, '.dsh-cloud')
  await using owner = await ownProject(data)
  if (!existsSync(join(dir, 'node_modules/@dsh-cloud/profile-base'))) installDependencies(dir, true)

  const settings = new LocalSettings(data)
  await using history = new History(data)
  const clients = new Map<ServerResponse, string>()
  function notify(event: WorkbenchEvent) {
    const message = frame(event)
    for (const [client, sessionId] of clients) {
      if (event.type === 'state' || event.sessionId === sessionId) client.write(message)
    }
  }
  const manager = new RuntimeManager(dir, settings, history, notify)
  const app = fastify({ forceCloseConnections: true })
  let site: URL
  app.addHook('onRequest', async (request, reply) => {
    const { host, origin, 'sec-fetch-site': source } = request.headers
    reply.header('Cache-Control', 'no-store').header('X-Frame-Options', 'DENY').header('Cross-Origin-Resource-Policy', 'same-origin')
    if (host !== site.host || ((origin || request.method === 'POST') && origin !== site.origin)
      || (source && !['same-origin', 'none'].includes(source))) {
      return reply.code(403).send({ error: '仅允许从本地工作台访问。' })
    }
  })
  app.setErrorHandler((error: Error & { statusCode?: number }, _, reply) => {
    if (error instanceof z.ZodError) return reply.code(400).send({ error: '参数无效，请检查 ' + error.issues[0].path.join('.') })
    reply.code(error.statusCode ?? 500).send({ error: error.message })
  })
  app.get('/api/events', async (request, reply) => {
    const { sessionId } = sessionRef.parse(request.query)
    reply.hijack()
    const response = reply.raw
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    clients.set(response, sessionId)
    response.write(frame({ type: 'state', sessionId }))
    const stream = manager.stream(sessionId)
    if (stream) response.write(frame({ type: 'stream', sessionId, runId: stream.runId, delta: stream.text, reset: true }))
    response.once('close', () => clients.delete(response))
  })
  app.get('/api/state', () => ({
    project: basename(dir), ...manager.state(), settings: settings.summary(), sessions: history.list(),
  } satisfies LocalState))
  app.get('/api/catalog', () => modelCatalog())
  app.post('/api/settings', async request => {
    const result = await settings.configure(requests.settings.parse(request.body))
    if (!result) notify({ type: 'state' })
    return result ?? { ok: true }
  })
  app.get('/api/session/:sessionId', request => history.trace(sessionRef.parse(request.params).sessionId))
  app.post('/api/run', request => manager.submit(requests.run.parse(request.body)))
  app.post('/api/rerun', async (request, reply) => {
    await manager.submit(requests.rerun.parse(request.body), sessionId => reply.send({ sessionId }))
  })
  app.post('/api/cancel', request => {
    manager.cancel(requests.cancel.parse(request.body).sessionId)
    return { ok: true }
  })
  app.post('/api/tool', request => manager.tool(requests.tool.parse(request.body)))
  app.register(serve, { root: join(import.meta.dirname, 'workbench') })

  const stop = Promise.withResolvers<void>()
  try {
    site = new URL(await app.listen({ port: 0, host: '127.0.0.1' }))
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop.resolve)
    console.log('本地开发工作台 ' + site.href + '　按 Ctrl+C 退出')
    openBrowser(site.href)
    await stop.promise
  } finally {
    for (const client of clients.keys()) client.end()
    await Promise.all([app.close(), manager.close()])
  }
}
