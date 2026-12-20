import { lazy, StrictMode, Suspense, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter, Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router'
import { QueryClient, QueryClientProvider, useIsFetching, useQueryClient } from '@tanstack/react-query'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { Boxes, ChartGantt, Check, ChevronDown, Database, Layers, LayoutGrid, RefreshCw, Users, SlidersHorizontal, SquareTerminal, type LucideIcon } from 'lucide-react'
import type { User, Workspace } from '@dsh-cloud/contracts'
import { WorkspaceContext, cache, usePlatform, useUser, useWorkspace, type Agent, type SystemInfo } from './api'
import { AgentAvatar, Brand, Feedback, short } from './ui'
import '../tokens.css'
import '../styles.css'
import './console.css'
import { Auth } from './pages/Auth'
import { DatabasePool } from './pages/Databases'
import { ModelLibrary } from './pages/Models'
import { Members } from './pages/Members'
import { Account, NoWorkspace, WorkspaceMenu } from './Account'
import { Agents } from './pages/Agents'
import { Versions } from './pages/Versions'
import { Config } from './pages/Config'
import { Playground } from './pages/Playground'

const Traces = lazy(() => import('./pages/traces/Traces'))

function App() {
  const user = useUser()
  if (user.error || user.isPending) return <Feedback error={user.error} />
  if (!user.data) return <Auth />
  return <SignedIn key={user.data.id} user={user.data} />
}

function SignedIn({ user }: { user: User }) {
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  return <QueryClientProvider client={queries}>
    <HashRouter>
      <Routes>
        <Route path="/:wid?/:page?/:id?" element={<Console user={user} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </HashRouter>
  </QueryClientProvider>
}

function Console({ user }: { user: User }) {
  const { wid } = useParams()
  const system = usePlatform<SystemInfo>('/system')
  const spaces = usePlatform<Workspace[]>('/workspaces')
  if (spaces.error || system.error || !system.data || !spaces.data) return <Feedback error={spaces.error || system.error} />
  if (!spaces.data.length) return <NoWorkspace user={user} />
  const current = spaces.data.find(space => space.id === wid)
  if (!current) return <Navigate replace to={'/' + spaces.data[0].id + '/agents'} />
  return <WorkspaceContext.Provider value={current}>
    <Dashboard key={current.id + current.role} spaces={spaces.data} system={system.data} user={user} />
  </WorkspaceContext.Provider>
}

const workspacePages = [
  { id: 'agents', title: 'Agents', Icon: LayoutGrid },
  { id: 'models', title: '模型库', Icon: Boxes },
  { id: 'databases', title: '数据库', Icon: Database },
  { id: 'members', title: '成员', Icon: Users },
]
const agentPages = [
  { id: 'versions', title: '版本管理', compact: '版本', Icon: Layers },
  { id: 'config', title: '运行配置', compact: '配置', Icon: SlidersHorizontal },
  { id: 'traces', title: '执行追踪', compact: '追踪', Icon: ChartGantt },
  { id: 'playground', title: 'Playground', compact: '调试', Icon: SquareTerminal },
]
const pages: { id: string; title: string; compact?: string; Icon: LucideIcon }[] = [...workspacePages, ...agentPages]

function NavLabel({ title, compact }: { title: string; compact?: string }) {
  if (!compact) return title
  return <><span className="nav-title">{title}</span><span className="nav-compact">{compact}</span></>
}

function Dashboard({ user, spaces, system }: { user: User; spaces: Workspace[]; system: SystemInfo }) {
  const space = useWorkspace()
  const { page = 'agents', id } = useParams()
  const navigate = useNavigate()
  const cache = useQueryClient()
  const fetching = useIsFetching()
  const { data: agents = [], isPending, error } = usePlatform<Agent[]>(space.path + '/agents')
  const agent = agents.find(a => a.id === id) || agents[0]
  const active = agent?.activeVersionId
  const workspace = useRef<HTMLElement>(null)
  useEffect(() => {
    workspace.current?.scrollTo(0, 0)
    document.title = [pages.find(p => p.id === page)?.title, agentPages.some(p => p.id === page) && agent?.name, 'dsh-cloud'].filter(Boolean).join(' · ')
  }, [page, agent?.name])
  const link = (view: string) => `/${space.id}/${view}` + (agent ? '/' + agent.id : '')
  const visiblePages = space.canEdit ? pages : pages.filter(item => item.id !== 'traces')
  if (!visiblePages.some(p => p.id === page) || (!isPending && !error && !agent && agentPages.some(p => p.id === page))) return <Navigate replace to={link('agents')} />
  return <div className="app-shell">
    <button className="skip-link" onClick={() => workspace.current?.focus()}>跳到主要内容</button>
    <Link className="brand-link" to={link('agents')} aria-label="dsh-cloud 首页"><Brand /></Link>
    <header className="topbar">
      <div className="topbar-left">
        <WorkspaceMenu spaces={spaces} />
        <span className="muted">/</span>
        <Dropdown.Root>
          <Dropdown.Trigger className="agent-switcher-btn" disabled={!agent} aria-label={'切换 Agent，当前为 ' + (agent?.name ?? '无')}>
            {agent && <AgentAvatar id={agent.id} />}
            <span className="truncate">{agent?.name || (isPending ? '加载中…' : '暂无 Agent')}</span><ChevronDown size={15} />
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content className="agent-dropdown" align="start" sideOffset={6} collisionPadding={10}>
              <Dropdown.Label className="dropdown-label">切换 Agent</Dropdown.Label>
              {agents.map(a => <Dropdown.Item key={a.id} className={'dropdown-item' + (a === agent ? ' is-selected' : '')}
                onSelect={() => navigate(`/${space.id}/${page}/${a.id}`)}>
                <AgentAvatar id={a.id} /><span className="truncate">{a.name}</span>
                {a === agent && <Check size={15} />}<span className="mono muted">{short(a.id)}</span>
              </Dropdown.Item>)}
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      </div>
      <div className="topbar-right">
        <Account user={user} />
        <button className="icon-btn is-bordered" aria-label="刷新数据" title="刷新数据" disabled={!!fetching} onClick={() => cache.invalidateQueries()}>
          <RefreshCw className={fetching ? 'spin' : ''} />
        </button>
      </div>
    </header>
    <aside className="sidebar" aria-label="主导航">
      <nav aria-label="工作区">
        {visiblePages.map(({ id, title, compact, Icon }, index) => <div key={id}>
          {(index === 0 || index === workspacePages.length) && <div className="nav-group-title">{index === 0 ? '工作空间' : '当前 Agent'}</div>}
          {!agent && index >= workspacePages.length ? <span className="nav-item" aria-disabled="true"><Icon /><NavLabel title={title} compact={compact} /></span> :
          <Link className={'nav-item' + (page === id ? ' is-active' : '')} to={link(id)} aria-label={title} aria-current={page === id ? 'page' : undefined}>
            <Icon /><NavLabel title={title} compact={compact} />{!index && <span className="nav-badge">{agents.length}</span>}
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
        {page === 'models' && <ModelLibrary />}
        {page === 'databases' && <DatabasePool />}
        {page === 'members' && <Members userId={user.id} />}
        {page === 'versions' && <Versions agent={agent} system={system} />}
        {page === 'config' && <Config agent={agent} />}
        {page === 'traces' && <Suspense fallback={<Feedback />}><Traces agent={agent} /></Suspense>}
        {agent && <Playground key={agent.sessionDatabaseVersion} agent={agent} visible={page === 'playground'} />}
      </>}
    </main>
  </div>
}

createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={cache}><App /></QueryClientProvider></StrictMode>)
