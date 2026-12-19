import { createContext, useContext } from 'react'
import { QueryClient, useQuery } from '@tanstack/react-query'
import type { RunAccepted, RunEvent, RunRequest, RunStatus, User, Workspace } from '@dsh-cloud/contracts'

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
  sessionDatabaseConfigured: boolean
  sessionDatabaseVersion: string | null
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
  key: string
  lastUsedAt: number | null
  revokedAt: null
  createdAt: number
}
interface DatabaseInfo {
  name: string
  type: 'postgres' | 'mysql'
  target: string
  poolSize: number
}
export interface WorkspaceDatabase extends DatabaseInfo { id: string; readonly: boolean }
export interface Database extends DatabaseInfo {
  slot: string
  databaseId: string
  readonly: boolean
  readonlyOverride: boolean
  poolSizeOverride: number | null
  updatedAt: number
}
export type SessionDatabase = (DatabaseInfo & { databaseId: string; configured: true }) | { configured: false }
export interface Probe { ok: boolean; latencyMs: number; error?: string }

export const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
export const WorkspaceContext = createContext<Workspace>(null!)
export function useWorkspace() {
  const workspace = useContext(WorkspaceContext)
  return { ...workspace, path: '/workspaces/' + workspace.id, canEdit: workspace.role !== 'viewer', owner: workspace.role === 'owner' }
}

export function setUser(user: User | null) {
  cache.setQueryData(['/auth/me'], user)
}

async function request(path: string, method: string, body?: unknown, signal?: AbortSignal) {
  const headers = new Headers()
  if (body !== undefined && !(body instanceof FormData)) headers.set('Content-Type', 'application/json')
  const res = await fetch('/platform' + path, {
    method, headers, signal, body: body instanceof FormData ? body : JSON.stringify(body),
  })
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login' && path !== '/auth/me') setUser(null)
    const data = res.headers.get('content-type')?.includes('application/json') ? await res.json() : null
    throw new RequestError(res.status, data?.message || `请求失败（HTTP ${res.status}）`)
  }
  return res
}

class RequestError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

export async function platform<T = void>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await request(path, method, body)
  return res.status === 204 ? undefined as T : res.json()
}

export function useUser() {
  return useQuery({ queryKey: ['/auth/me'], queryFn: async () => {
    try { return await platform<User>('/auth/me') }
    catch (error) {
      if (error instanceof RequestError && error.status === 401) return null
      throw error
    }
  } })
}

export function playground(agentId: string, signal: AbortSignal) {
  const root = '/agents/' + agentId + '/playground'
  async function post<T>(path: string, body?: unknown): Promise<T> {
    return (await request(root + path, 'POST', body, signal)).json()
  }
  async function* events(id: string, after: number): AsyncGenerator<RunEvent> {
    const res = await request(`${root}/runs/${id}/events?after=${after}`, 'GET', undefined, signal)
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

export function usePlatform<T>(path: string, enabled = true) {
  return useQuery({ queryKey: [path], queryFn: () => platform<T>(path), enabled })
}

export function useKeys(id: string) {
  const { canEdit } = useWorkspace()
  const path = `/agents/${id}/api-keys`
  return useQuery({
    queryKey: [path],
    queryFn: async () => (await platform<(ApiKey | { revokedAt: number })[]>(path)).filter((k): k is ApiKey => k.revokedAt === null),
    gcTime: 0, enabled: canEdit,
  })
}
