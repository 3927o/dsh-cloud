import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router'
import { ChartGantt, ChevronLeft, ChevronRight, ListFilter, RefreshCw, Search, TriangleAlert } from 'lucide-react'
import type { SessionPage, SessionQuery, SessionSummary, SessionTrace } from '@dsh-cloud/contracts'
import { platform, type Agent } from '../../api'
import { date, EmptyState, Feedback, IconButton, PageHeader, short } from '../../ui'
import { statusText } from './events'
import { Explorer } from './Explorer'
import './traces.css'

const historyNote = {
  ok: '',
  empty: '暂无会话事件。可先查看平台的 Run 记录。',
  not_configured: '尚未绑定会话库。请在运行配置中绑定后重试。',
  unavailable: '暂时无法读取会话库。请检查连接和访问权限后重试。',
}

function Summary({ session }: { session: SessionSummary }) {
  const { latestRun: latest, sessionId, lastActiveAt, runCount, firstInput, hasIssue } = session
  return <>
    <span className="spread">
      <span className="mono" title={sessionId}>{short(sessionId)}</span>
      <span className="muted tnum">{date(lastActiveAt)}</span>
    </span>
    <span className="truncate" title={firstInput ?? undefined}>{firstInput ?? '尚无输入'}</span>
    <span className="spread muted">
      <span className="row tnum">{runCount} 次 Run
        {hasIssue && <span className="trace-issue"><TriangleAlert size={13} />报错/重试</span>}
      </span>
      {latest && <span className="trace-status" data-status={latest.status}>{statusText[latest.status]}</span>}
    </span>
  </>
}

export default function Traces({ agent }: { agent: Agent }) {
  const [params, setParams] = useSearchParams()
  const [filters, setFilters] = useState<SessionQuery>()
  const { q: search = '', hasIssue: issues = false, page = 1 } = filters ?? {}
  const [showList, setShowList] = useState(false)
  const root = '/agents/' + agent.id + '/sessions'
  const query = new URLSearchParams({ page: String(page), q: search.trim(), hasIssue: String(issues) })
  const listPath = root + '?' + query
  const list = useQuery({ queryKey: [listPath], queryFn: () => platform<SessionPage>(listPath), gcTime: 0 })
  const sessions = list.data?.sessions
  const filtered = !!search.trim() || issues || page > 1
  const session = params.get('session')
  const latest = sessions?.[0]?.sessionId
  // 仅首次进入时选中最近会话。清空筛选和返回第一页也要等待手动选择。
  useEffect(() => {
    if (!session && !filters && latest) setParams({ session: latest }, { replace: true })
  }, [session, filters, latest, setParams])
  const detailPath = root + '/' + encodeURIComponent(session ?? '') + '/trace'
  const detail = useQuery({
    queryKey: [detailPath, agent.sessionDatabaseVersion], queryFn: () => platform<SessionTrace>(detailPath),
    enabled: !!session, gcTime: 0,
  })
  const busy = list.isFetching || detail.isFetching
  function refresh() {
    void list.refetch()
    if (session) void detail.refetch()
  }
  function filter(q: string, onlyIssues: boolean, current = 1) {
    setFilters({ q, hasIssue: onlyIssues, page: current })
    if (params.has('session')) setParams({}, { replace: true })
  }
  const trace = detail.data
  return <div className="page-container trace-page">
    <PageHeader title="执行追踪" subtitle={agent.name + ' 的会话历史与调用详情'}>
      <div className="row">
        {session && <button className="btn btn-secondary trace-pick" aria-expanded={showList} onClick={() => setShowList(!showList)}>
          <ListFilter />{showList ? '查看详情' : '会话'}
        </button>}
        <button className="btn btn-secondary" disabled={busy} onClick={refresh}>
          <RefreshCw className={busy ? 'spin' : ''} />{busy ? '读取中' : '刷新'}
        </button>
      </div>
    </PageHeader>
    <div className="trace-workspace">
      <aside className="panel trace-sessions" aria-label="会话列表" data-open={showList || !session || !!list.error}>
        <div className="trace-filters">
          <h2 className="panel-title">会话</h2>
          <label className="input-wrap">
            <Search /><input type="search" className="input" aria-label="搜索会话" maxLength={256} value={search}
              placeholder="会话 ID、Run ID 或首条输入" onChange={e => filter(e.target.value, issues)} />
          </label>
          <label><input type="checkbox" checked={issues} onChange={e => filter(search, e.target.checked)} />仅看含报错/重试</label>
        </div>
        <div className="trace-session-list" key={listPath}>
          {list.error || !sessions ? <Feedback error={list.error} /> : sessions.length === 0 ?
            <div className="feedback">{filtered ? <>没有匹配的会话<button className="btn btn-ghost" onClick={() => filter('', false)}>清除筛选</button></> : '还没有会话'}</div> :
            sessions.map(item => <button key={item.sessionId} aria-pressed={item.sessionId === session}
              onClick={() => { setParams({ session: item.sessionId }, { replace: true }); setShowList(false) }}>
              <Summary session={item} />
            </button>)}
        </div>
        <div className="spread trace-pages">
          <IconButton label="上一页" disabled={page === 1} onClick={() => filter(search, issues, page - 1)}><ChevronLeft /></IconButton>
          <span className="muted tnum">第 {page} 页</span>
          <IconButton label="下一页" disabled={!list.data?.hasMore} onClick={() => filter(search, issues, page + 1)}><ChevronRight /></IconButton>
        </div>
      </aside>
      {session ? <section className="panel trace-detail" aria-label="会话详情">
        {detail.error || !trace ? <Feedback error={detail.error} /> : <>
          {trace.state !== 'ok' && <div className="inline-note" role="status">
            {historyNote[trace.state]}
            {trace.state !== 'empty' && <button className="btn btn-sm btn-secondary" disabled={busy} onClick={refresh}>重试</button>}
          </div>}
          <Explorer key={session} trace={trace} />
        </>}
      </section> : sessions?.length ? <EmptyState icon={ChartGantt} title="选择会话" hint="从列表选择一条会话，查看 Run 和执行事件。" /> :
        list.isPending || list.error ? <Feedback error={list.error} /> :
        <EmptyState icon={ChartGantt} title={filtered ? '没有匹配的执行记录' : '还没有执行记录'}
          hint={filtered ? '请调整搜索词或筛选条件。' : '通过 Playground 或业务 API 发起对话后，可在这里查看执行详情。'} />}
    </div>
  </div>
}
