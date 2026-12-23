import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { basename, join } from 'node:path'
import fastify from 'fastify'
import serve from '@fastify/static'
import { z } from 'zod'
import { readProfile } from '@dsh-cloud/platform/profiles'
import { modelCatalog } from '@dsh-cloud/platform/settings'
import { ensureLocalDirectory, installDependencies } from '../project.ts'
import { History } from './history.ts'
import { RuntimeManager } from './reload.ts'
import { change, LocalSettings, selection } from './settings.ts'
import type { LocalState } from './protocol.ts'

const run = z.object({ sessionId: z.uuid(), input: z.string().trim().min(1), context: z.unknown().optional(), model: selection.optional() })
const rerun = z.object({ sessionId: z.uuid(), runId: z.uuid(), model: selection.optional() })
const tool = z.object({ name: z.string().min(1), args: z.record(z.string(), z.unknown()) })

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
  if (!existsSync(join(dir, 'node_modules/@dsh-cloud/profile-base'))) installDependencies(dir, true)

  const data = join(dir, '.dsh-cloud')
  const settings = new LocalSettings(data)
  const history = new History(data)
  const clients = new Set<ServerResponse>()
  function notify(type: string, value: unknown = null) {
    const frame = 'event: ' + type + '\ndata: ' + JSON.stringify(value) + '\n\n'
    for (const client of clients) client.write(frame)
  }
  const manager = new RuntimeManager(dir, settings, () => notify('state'))
  const app = fastify()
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
  app.get('/api/events', async (_, reply) => {
    reply.hijack()
    const response = reply.raw
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    clients.add(response)
    response.write('event: state\ndata: null\n\n')
    response.once('close', () => clients.delete(response))
  })
  app.get('/api/state', () => ({
    project: basename(dir), ...manager.state(), settings: settings.summary(), sessions: history.list(),
  } satisfies LocalState))
  app.get('/api/catalog', () => modelCatalog())
  app.post('/api/settings', async request => {
    const result = await settings.configure(change.parse(request.body))
    if (!result) notify('state')
    return result ?? { ok: true }
  })
  app.get('/api/session/:id', request => history.trace(z.object({ id: z.uuid() }).parse(request.params).id))
  app.post('/api/run', request => manager.use(host => history.run(host, run.parse(request.body), notify)))
  app.post('/api/rerun', async (request, reply) => {
    const input = rerun.parse(request.body)
    await manager.use(host => history.rerun(host, input, notify, sessionId => reply.send({ sessionId })))
  })
  app.post('/api/cancel', request => {
    history.cancel(z.object({ sessionId: z.uuid() }).parse(request.body).sessionId)
    return { ok: true }
  })
  app.post('/api/tool', request => {
    const { name, args } = tool.parse(request.body)
    return manager.use(host => host.tool(name, args))
  })
  app.register(serve, { root: join(import.meta.dirname, 'workbench') })

  async function close() {
    for (const client of clients) client.end()
    await Promise.all([app.close(), history.close(), manager.close()])
  }
  try { site = new URL(await app.listen({ port: 0, host: '127.0.0.1' })) }
  catch (error) { await close(); throw error }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, close)
  console.log('本地开发工作台 ' + site.href + '　按 Ctrl+C 退出')
  openBrowser(site.href)
}
