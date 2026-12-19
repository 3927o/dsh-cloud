import { useState, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { Boxes, Grid2X2, Layers, List, Pencil, Plus, Search, SearchX, SlidersHorizontal, SquareTerminal } from 'lucide-react'
import { platform, useWorkspace, type Agent } from '../api'
import { AgentAvatar, CopyButton, Editor, EmptyState, IconButton, Meta, PageHeader, Status, field, short, sessionDatabaseText } from '../ui'
import './agents.css'

const compactView = matchMedia('(max-width: 1080px)')
function observeWidth(update: () => void) {
  compactView.addEventListener('change', update)
  return () => compactView.removeEventListener('change', update)
}

export function Agents({ agents, selected }: { agents: Agent[]; selected?: string }) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('全部')
  const compact = useSyncExternalStore(observeWidth, () => compactView.matches)
  const [grid, setGrid] = useState(false)
  const [editing, setEditing] = useState<Agent | 'new'>()
  const workspace = useWorkspace()
  const path = workspace.path + '/agents'
  const navigate = useNavigate()
  const cache = useQueryClient()
  const groups: Record<string, Agent[]> = {
    全部: agents, 已激活: agents.filter(a => a.activeVersionId), 未激活: agents.filter(a => !a.activeVersionId),
    排空中: agents.filter(a => a.drainingVersionCount),
  }
  const term = search.trim().toLowerCase()
  const rows = groups[filter].filter(a => [a.name, a.description, a.id, a.activeVersionId]
    .some(v => v?.toLowerCase().includes(term)))
  const current = editing === 'new' ? undefined : editing
  const calls = agents.reduce((count, a) => count + a.runs24h, 0)
  const create = workspace.canEdit && <button className="btn btn-primary" onClick={() => setEditing('new')}><Plus />新建 Agent</button>

  async function save(form: FormData) {
    const body = { name: field(form, 'name'), description: field(form, 'description') }
    if (!body.name) throw new Error('请输入 Agent 名称。')
    if (current) await platform('/agents/' + current.id, 'PATCH', body)
    else {
      const created = await platform<Agent>(path, 'POST', body)
      await cache.invalidateQueries({ queryKey: [path] })
      navigate('/' + workspace.id + '/versions/' + created.id)
      return
    }
    await cache.invalidateQueries({ queryKey: [path] })
  }

  function actions(a: Agent) {
    return <div className="icon-actions" role="group" aria-label={a.name + ' 的操作'} onClick={e => e.stopPropagation()}>
      {workspace.canEdit && <IconButton label="编辑 Agent" onClick={() => setEditing(a)}><Pencil /></IconButton>}
      <IconButton label="查看版本" onClick={() => navigate('/' + workspace.id + '/versions/' + a.id)}><Layers /></IconButton>
      <IconButton label="运行配置" onClick={() => navigate('/' + workspace.id + '/config/' + a.id)}><SlidersHorizontal /></IconButton>
      <Link className="btn btn-sm btn-secondary" to={'/' + workspace.id + '/playground/' + a.id} title="打开 Playground"><SquareTerminal />调试</Link>
    </div>
  }
  function identity(a: Agent) {
    return <div className="agent-name-cell">
      <AgentAvatar id={a.id} />
      <div className="agent-info">
        <div className="agent-name">
          <Link className="truncate" title={a.name} to={'/' + workspace.id + '/versions/' + a.id} onClick={e => e.stopPropagation()}>{a.name}</Link>
          {selected === a.id && <span className="current-agent">当前</span>}
        </div>
        <div className="truncate muted" title={a.description || a.id}>{a.description || short(a.id)}</div>
      </div>
    </div>
  }
  function runs(a: Agent) {
    return <div className="run-counts tnum">
      <span>{a.runningRuns} 执行</span><span>{a.queuedRuns} 排队</span>
      {a.drainingVersionCount > 0 && <span className="pill pill-warning">{a.drainingVersionCount} 个版本排空中</span>}
    </div>
  }

  return <div className="page-container">
    <PageHeader title="Agents" subtitle={agents.length
      ? `共 ${agents.length} 个 Agent，近 24 小时调用 ${calls.toLocaleString()} 次` : '管理 Agent 的版本、配置和运行状态'}>
      {agents.length > 0 && create}
    </PageHeader>
    {!agents.length ? <EmptyState icon={Boxes} title="还没有 Agent" hint={workspace.canEdit ? "先为 Agent 命名，再上传 Profile 压缩包并查看预检结果。" : "空间成员创建 Agent 后会在这里显示。"}>
      {create}
    </EmptyState> : <>
      <div className="toolbar">
        <div className="status-filters" role="group" aria-label="按状态筛选">
          {Object.entries(groups).map(([key, items]) => <button key={key} aria-pressed={key === filter}
            onClick={() => setFilter(key)} className="filter-btn">
            {key}<span className="tab-count">{items.length}</span>
          </button>)}
        </div>
        <div className="toolbar-tools">
          <label className="search-box"><Search /><input type="search" className="input" aria-label="搜索名称、说明、ID 或当前版本"
            placeholder="搜索名称、ID 或当前版本" value={search} onChange={e => setSearch(e.target.value)} /></label>
          {!compact && <div className="segmented" role="group" aria-label="切换视图">
            {[List, Grid2X2].map((Icon, i) => <button key={i} aria-label={i ? '卡片视图' : '列表视图'} aria-pressed={grid === !!i}
              onClick={() => setGrid(!!i)} className={'segmented-btn is-icon' + (grid === !!i ? ' is-active' : '')}><Icon /></button>)}
          </div>}
        </div>
      </div>
      <span className="sr-only" role="status">找到 {rows.length} 个 Agent</span>
      {!rows.length ? <EmptyState icon={SearchX} title="没有匹配的 Agent" hint="试试其他关键词或状态。">
        <button className="btn btn-secondary" onClick={() => { setSearch(''); setFilter('全部') }}>清除筛选</button>
      </EmptyState> : grid || compact ? <div className="agents-grid">
        {rows.map(a => <article className="agent-card" key={a.id} onClick={() => navigate('/' + workspace.id + '/versions/' + a.id)}>
          <div className="agent-card-top">{identity(a)}<Status value={a.status} /></div>
          <div className="agent-card-meta">
            <Meta label="任务">{runs(a)}</Meta><Meta label="会话库">{sessionDatabaseText(a)}</Meta><Meta label="24h 调用">{a.runs24h.toLocaleString()}</Meta>
          </div>
          <div className="agent-card-actions"><span className="muted"><span className="mono">{short(a.activeVersionId)}</span> · {a.versionCount} 个版本</span>{actions(a)}</div>
        </article>)}
      </div> : <div className="panel table-panel">
        <table className="agents-table">
          <thead><tr>{['Agent', '当前版本', '任务', '会话库', '24h 调用', '操作'].map(t => <th scope="col" key={t}>{t}</th>)}</tr></thead>
          <tbody>{rows.map(a => <tr key={a.id} onClick={() => navigate('/' + workspace.id + '/versions/' + a.id)}>
            <td>{identity(a)}</td><td><div className="row"><Status value={a.status} /><span className="mono muted" title={a.activeVersionId ?? ''}>{short(a.activeVersionId)}</span></div></td>
            <td>{runs(a)}</td><td>{sessionDatabaseText(a)}</td><td className="tnum">{a.runs24h.toLocaleString()}</td><td>{actions(a)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </>}
    {editing && <Editor title={current ? '编辑 Agent' : '新建 Agent'} submit={current ? '保存' : '创建'} onClose={() => setEditing(undefined)} save={save}>
      {current && <div className="field"><label htmlFor="agent-id">Agent ID</label>
        <div className="row"><input id="agent-id" readOnly className="input mono" value={current.id} /><CopyButton label="复制 Agent ID" text={current.id} /></div>
      </div>}
      <label className="field">名称<input name="name" className="input" required defaultValue={current?.name} placeholder="例如，入职问答助手" /></label>
      <label className="field">说明（可选）<input name="description" className="input" defaultValue={current?.description ?? ''} placeholder="简述 Agent 的用途" /></label>
      {!current && <span className="field-hint">创建后将进入版本管理，上传 Profile 即可开始预检。</span>}
    </Editor>}
  </div>
}
