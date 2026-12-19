import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter, Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router'
import { QueryClient, QueryClientProvider, useIsFetching, useQueryClient } from '@tanstack/react-query'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { Check, ChevronDown, Layers, LayoutGrid, RefreshCw, Server, SlidersHorizontal, SquareTerminal } from 'lucide-react'
import { ApiContext, createClient, useAdmin, type Agent, type Client, type SystemInfo } from './api'
import { AgentAvatar, Brand, Editor, Feedback, field, short } from './ui'
import '../tokens.css'
import '../styles.css'
import './console.css'
import { Connect, ConnectionFields } from './pages/Connect'
import { Agents } from './pages/Agents'
import { Versions } from './pages/Versions'
import { Config } from './pages/Config'
import { Playground } from './pages/Playground'

interface Connection {
  id: number
  api: Client
  system: SystemInfo
  cache: QueryClient
}

function App() {
  const [connection, setConnection] = useState<Connection>()
  const [editing, setEditing] = useState(false)

  async function connect(form: FormData) {
    const address = field(form, 'base')
    let endpoint: URL
    try { endpoint = new URL(address) }
    catch { throw new Error('请填写完整的 API 地址，包含 http:// 或 https://。') }
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.search || endpoint.hash || endpoint.username || endpoint.password)
      throw new Error('请使用 HTTP 或 HTTPS 地址，去掉登录信息、查询参数和锚点。')
    const base = endpoint.href.replace(/\/$/, '')
    const key = field(form, 'key')
    if (!key) throw new Error('请输入管理密钥。')
    const api = createClient(base, key)
    const system = await api.admin<SystemInfo>('/system').catch((error: unknown) => {
      if (error instanceof TypeError) throw new Error('无法连接 API，请检查服务地址、网络和跨域设置。')
      if (error instanceof SyntaxError) throw new Error('服务未返回系统信息，请检查 API 地址。')
      if (error instanceof Error && error.message === 'Invalid admin key') throw new Error('管理密钥无效，请核对 PLATFORM_ADMIN_KEY。')
      throw error
    })
    if (!system?.dshVersion) throw new Error('未获取到 dsh-cloud 系统信息，请检查 API 地址。')
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })
    setConnection({ id: (connection?.id ?? 0) + 1, api, system, cache })
  }

  if (!connection) return <Connect connect={connect} />
  return <>
    <ApiContext.Provider value={connection.api}>
      <QueryClientProvider client={connection.cache}>
        <HashRouter>
          <Routes>
            <Route path="/:page?/:id?" element={<Workspace key={connection.id}
              connection={connection} reconnect={() => setEditing(true)} />} />
            <Route path="*" element={<Navigate to="/agents" replace />} />
          </Routes>
        </HashRouter>
      </QueryClientProvider>
    </ApiContext.Provider>
    {editing && <Editor title="更换 API 连接" submit="重新连接" save={connect} onClose={() => setEditing(false)}>
      <ConnectionFields base={connection.api.base} />
      <span className="field-hint">请确认地址可信。连接成功后将清空本页的对话视图。</span>
    </Editor>}
  </>
}

const pages = [
  { id: 'agents', title: 'Agents', Icon: LayoutGrid },
  { id: 'versions', title: '版本管理', Icon: Layers },
  { id: 'config', title: '运行配置', Icon: SlidersHorizontal },
  { id: 'playground', title: 'Playground', Icon: SquareTerminal },
]

function Workspace({ connection, reconnect }: { connection: Connection; reconnect: () => void }) {
  const { api, system } = connection
  const { page = 'agents', id } = useParams()
  const navigate = useNavigate()
  const cache = useQueryClient()
  const fetching = useIsFetching()
  const { data: agents = [], isPending, error } = useAdmin<Agent[]>('/agents')
  const agent = agents.find(a => a.id === id) || agents[0]
  const active = agent?.activeVersionId
  const workspace = useRef<HTMLElement>(null)
  const [playgroundKey, resetPlayground] = useState(0)
  useEffect(() => {
    workspace.current?.scrollTo(0, 0)
    document.title = [pages.find(p => p.id === page)?.title, page !== 'agents' && agent?.name, 'dsh-cloud'].filter(Boolean).join(' · ')
  }, [page, agent?.name])
  const link = (view: string) => agent ? `/${view}/${agent.id}` : '/agents'
  if (!pages.some(p => p.id === page) || (!isPending && !error && !agent && page !== 'agents')) return <Navigate replace to="/agents" />
  return <div className="app-shell">
    <button className="skip-link" onClick={() => workspace.current?.focus()}>跳到主要内容</button>
    <Link className="brand-link" to={link('agents')} aria-label="dsh-cloud 首页"><Brand /></Link>
    <header className="topbar">
      <div className="topbar-left">
        <span className="muted">当前 Agent</span>
        <Dropdown.Root>
          <Dropdown.Trigger className="agent-switcher-btn" disabled={!agent} aria-label={'切换 Agent，当前为 ' + (agent?.name ?? '无')}>
            {agent && <AgentAvatar id={agent.id} />}
            <span className="truncate">{agent?.name || (isPending ? '加载中…' : '暂无 Agent')}</span><ChevronDown size={15} />
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content className="agent-dropdown" align="start" sideOffset={6} collisionPadding={10}>
              <Dropdown.Label className="dropdown-label">切换 Agent</Dropdown.Label>
              {agents.map(a => <Dropdown.Item key={a.id} className={'dropdown-item' + (a === agent ? ' is-selected' : '')}
                onSelect={() => navigate(`/${page}/${a.id}`)}>
                <AgentAvatar id={a.id} /><span className="truncate">{a.name}</span>
                {a === agent && <Check size={15} />}<span className="mono muted">{short(a.id)}</span>
              </Dropdown.Item>)}
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      </div>
      <div className="topbar-right">
        <button className="btn btn-ghost endpoint" onClick={reconnect} title={'更换 API 连接 · ' + api.base} aria-label={'更换 API 连接，当前为 ' + api.base}>
          <Server /><span className="truncate">{new URL(api.base).host}</span><ChevronDown />
        </button>
        <button className="icon-btn is-bordered" aria-label="刷新数据" title="刷新数据" disabled={!!fetching} onClick={() => cache.invalidateQueries()}>
          <RefreshCw className={fetching ? 'spin' : ''} />
        </button>
      </div>
    </header>
    <aside className="sidebar" aria-label="主导航">
      <nav aria-label="工作区">
        {pages.map(({ id, title, Icon }, index) => <div key={id}>
          {index <= 1 && <div className="nav-group-title">{index === 0 ? '工作区' : 'Agent 功能'}</div>}
          {!agent && index > 0 ? <span className="nav-item" aria-disabled="true"><Icon />{title}</span> :
          <Link className={'nav-item' + (page === id ? ' is-active' : '')} to={link(id)} aria-current={page === id ? 'page' : undefined}>
            <Icon />{title}{!index && <span className="nav-badge">{agents.length}</span>}
          </Link>}
        </div>)}
      </nav>
      <div className="sidebar-footer">
        {agent && <Link to={link('versions')} className="runtime-version">
          <span className={'dot ' + (active ? 'dot-success' : 'dot-muted')} />当前版本
          <strong className="mono" title={active || ''}>{active ? short(active) : '未激活'}</strong>
        </Link>}
        <div className="spread">DSH<span className="mono">{system.dshVersion}</span></div>
        <div className="spread">Node.js<span className="mono">{system.nodeVersion}</span></div>
        <div className="spread">平台库<span className="mono">{system.databaseType}</span></div>
      </div>
    </aside>
    <main className="main-workspace" key={agent?.id} ref={workspace} tabIndex={-1}>
      {error || isPending ? <Feedback error={error} /> : <>
        {page === 'agents' && <Agents agents={agents} selected={agent?.id} />}
        {page === 'versions' && <Versions agent={agent} system={system} />}
        {page === 'config' && <Config agent={agent} onStorageChange={() => resetPlayground(n => n + 1)} />}
        {agent && <Playground key={playgroundKey} agent={agent} visible={page === 'playground'} />}
      </>}
    </main>
  </div>
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
