import { createContext, useContext } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { RunAccepted, RunEvent, RunRequest, RunStatus } from '@dsh-cloud/contracts'

export interface SystemInfo {
  nodeVersion: string
  dshVersion: string
  profileBaseVersion: string
  databaseType: string
  maxUploadBytes: number
}
export interface Agent {
  id: string
  name: string
  description: string | null
  status: 'empty' | 'inactive' | 'active'
  activeVersionId: string | null
  versionCount: number
  runs24h: number
  runningRuns: number
  queuedRuns: number
  drainingVersionCount: number
  declaredSlots: number
  boundSlots: number
}
export interface Version {
  id: string
  status: 'building' | 'ready' | 'failed'
  summary: string | null
  archiveSize: number | null
  archiveSha256: string | null
  createdAt: number
  isActive: boolean
  isDraining: boolean
  canActivate: boolean
  databases: Record<string, { readonly?: boolean }>
  missingSlots: string[]
}
export interface Report {
  checks: { id: string; title: string; status: 'passed' | 'failed' | 'skipped'; detail: string }[]
  stage?: string
  durationMs?: number
  buildLog?: string
  error?: string
  logs?: { level: string; message: string }[]
}
export type VersionDetail = Version & { preflightReport: Report | null }
export interface Credential { ref: string; preview: string; updatedAt: number }
export interface ApiKey {
  id: string
  name: string | null
  key: string | null
  lastUsedAt: number | null
  revokedAt: number | null
  createdAt: number
}
export interface Database {
  slot: string
  type: 'postgres' | 'mysql'
  target: string
  readonly: boolean
  declaredReadonly: boolean
  effectiveReadonly: boolean
  poolSize: number
  updatedAt: number
  inUseByVersionIds: string[]
}
export interface SessionDatabase {
  type: Database['type']
  target: string
  isDefault: boolean
  poolSize: number
  updatedAt: number
}
export interface Probe { ok: boolean; latencyMs: number; error?: string }

export function createClient(base: string, adminKey: string) {
  async function request(key: string, path: string, method: string, body?: unknown, signal?: AbortSignal) {
    const headers = new Headers({ Authorization: 'Bearer ' + key })
    if (body !== undefined && !(body instanceof FormData)) headers.set('Content-Type', 'application/json')
    const res = await fetch(base + path, {
      method, headers, signal, body: body instanceof FormData ? body : JSON.stringify(body),
    })
    if (!res.ok) {
      const data = res.headers.get('content-type')?.includes('application/json') ? await res.json() : null
      throw new Error(data?.message || `请求失败（HTTP ${res.status}）`)
    }
    return res
  }

  async function admin<T = void>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await request(adminKey, '/admin' + path, method, body)
    return res.status === 204 ? undefined as T : res.json()
  }

  // 调试请求与业务调用共享 /v1 协议，始终使用当前 Agent 的密钥。
  function runtime(key: string, signal: AbortSignal) {
    async function post<T>(path: string, body?: unknown): Promise<T> {
      return (await request(key, '/v1' + path, 'POST', body, signal)).json()
    }
    async function* events(id: string, after: number): AsyncGenerator<RunEvent> {
      const res = await request(key, `/v1/runs/${id}/events?after=${after}`, 'GET', undefined, signal)
      let buffer = ''
      for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
        // 同一帧可能跨多个网络分块，心跳注释没有 data 行。
        const frames = (buffer + chunk).split(/\r?\n\r?\n/)
        buffer = frames.pop()!
        for (const frame of frames) {
          const line = frame.split('\n').find(s => s.startsWith('data:'))
          if (line) yield JSON.parse(line.slice(5))
        }
      }
    }
    return {
      createSession: () => post<{ sessionId: string }>('/sessions'),
      submit: (session: string, body: RunRequest) => post<RunAccepted>(`/sessions/${session}/runs`, body),
      cancel: (id: string) => post<{ status: RunStatus }>(`/runs/${id}/cancel`),
      events,
    }
  }

  return { admin, runtime, base }
}

export type Client = ReturnType<typeof createClient>
export const ApiContext = createContext<Client | null>(null)
export const useApi = () => useContext(ApiContext)!

export function useAdmin<T>(path: string) {
  const api = useApi()
  return useQuery({ queryKey: [path], queryFn: () => api.admin<T>(path) })
}

export function useKeys(id: string) {
  const api = useApi()
  const path = `/agents/${id}/api-keys`
  return useQuery({
    queryKey: [path],
    queryFn: async () => (await api.admin<ApiKey[]>(path)).filter(k => !k.revokedAt),
    gcTime: 0,
  })
}
