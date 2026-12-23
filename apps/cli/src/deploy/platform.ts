import { Entry } from '@napi-rs/keyring'
import { stripVTControlCharacters } from 'node:util'
import { z } from 'zod'
import { roles } from '@dsh-cloud/contracts'
import type { Terminal } from './terminal.ts'

export function siteOrigin(value: string) {
  const url = URL.parse(value)
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('请填写平台站点根地址，例如 https://cloud.example.com。')
  }
  return url.origin
}

const resource = z.object({ id: z.uuid(), name: z.string() })
const workspace = resource.extend({ role: z.enum(roles) })
const system = z.object({ dshVersion: z.string(), profileBaseVersion: z.string(), maxUploadBytes: z.int().positive() })
const models = z.object({ providers: z.array(z.object({ models: z.array(z.unknown()) })) })
const version = z.object({
  id: z.uuid(), status: z.enum(['ready', 'failed', 'building']), canActivate: z.boolean(), isActive: z.boolean(),
  preflightReport: z.object({
    ok: z.boolean(), stage: z.string(), error: z.string().optional(),
    checks: z.array(z.object({ title: z.string(), status: z.enum(['passed', 'failed', 'skipped']), detail: z.string() })),
  }).nullable(),
})
export type Deployment = z.infer<typeof version>

async function result<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('平台未返回 JSON，请检查站点地址和 /platform 路由。HTTP ' + response.status)
  }
  const body = await response.json()
  if (!response.ok) {
    const reason = typeof body.message === 'string' ? stripVTControlCharacters(body.message) : response.statusText
    throw new Error('平台请求失败（HTTP ' + response.status + '）' + reason)
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) throw new Error('平台响应格式不匹配，请确认 CLI 与目标平台版本一致。')
  return parsed.data
}

export class Platform {
  private readonly entry: Entry
  private cookie: string | null
  private readonly terminal: Terminal
  private readonly site: string

  constructor(site: string, terminal: Terminal) {
    this.terminal = terminal
    this.site = site
    this.entry = new Entry('dsh-cloud.deploy', site)
    this.cookie = this.entry.getPassword()
  }

  private async send(path: string, options: RequestInit, cookie?: string) {
    try {
      return await fetch(this.site + '/platform' + path, {
        ...options, redirect: 'error',
        headers: { Origin: this.site, ...cookie ? { Cookie: cookie } : {}, ...options.headers },
      })
    } catch (error) {
      throw new Error('无法访问 ' + this.site + '，请检查站点地址、网络和证书。', { cause: error })
    }
  }

  private async login() {
    console.log('登录 ' + this.site)
    const username = await this.terminal.ask('用户名')
    const password = await this.terminal.ask('密码（不回显）', '', true)
    const response = await this.send('/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }),
    })
    await result(response, z.object({ username: z.string() }))
    const session = response.headers.getSetCookie().find(value => value.startsWith('dsh_session='))?.split(';')[0]
    if (!session) throw new Error('平台未返回登录会话。')
    this.entry.setPassword(session)
    return session
  }

  private async request<T>(path: string, schema: z.ZodType<T>, options: RequestInit = {}) {
    this.cookie ??= await this.login()
    let response = await this.send(path, options, this.cookie)
    if (response.status === 401) {
      await response.body?.cancel()
      console.log('登录已过期，请重新登录。')
      this.cookie = await this.login()
      response = await this.send(path, options, this.cookie)
    }
    return result(response, schema)
  }

  system() { return this.request('/system', system) }
  workspaces() { return this.request('/workspaces', z.array(workspace)) }
  agents(id: string) { return this.request('/workspaces/' + id + '/agents', z.array(resource)) }

  createAgent(id: string, name: string) {
    return this.request('/workspaces/' + id + '/agents', resource, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
    })
  }

  async hasModels(id: string) {
    const { providers } = await this.request('/agents/' + id + '/models', models)
    return providers.some(p => p.models.length > 0)
  }

  upload(id: string, archive: Buffer<ArrayBuffer>, summary: string) {
    return this.request('/agents/' + id + '/versions', version, {
      method: 'POST', body: archive, headers: {
        'Content-Type': 'application/gzip', ...summary ? { 'X-Version-Summary': encodeURIComponent(summary) } : {},
      },
    })
  }

  activate(id: string, versionId: string) {
    return this.request('/agents/' + id + '/versions/' + versionId + '/activate', z.object({ activeVersionId: z.literal(versionId) }), {
      method: 'POST',
    })
  }
}
