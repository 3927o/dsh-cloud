import { useCallback, useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { ArrowUp, Braces, ChartGantt, FileText, MessageSquarePlus, RotateCcw, Settings2, Square, SquareTerminal, Wrench } from 'lucide-react'
import type { ModelSelection } from '@dsh-cloud/contracts'
import type { LocalState, LocalTrace } from '@dsh-cloud/contracts/workbench'
import { Brand, errorText, Feedback, short } from '../src/ui'
import '../tokens.css'
import '../styles.css'
import '../src/console.css'
import { ModelSelect } from '../src/pages/ModelFields'
import { Messages } from '../src/pages/Messages'
import { api, cache, conversation, useEvents, useLocal } from './api'
import { Plugins, Prompts, Tools, Trace } from './Inspect'
import { Settings } from './Settings'
import './workbench.css'

const tabs = [['执行追踪', ChartGantt], ['提示词', FileText], ['工具', Wrench], ['插件与日志', SquareTerminal]] as const
const labels = { loading: '加载中', ready: '已就绪', error: '加载失败', pending: '等待重载' }

function App() {
  const { data, error } = useLocal<LocalState>('state')
  const [session, setSession] = useState<{ id: string; run?: string }>()
  const [settings, open] = useState(false)
  useEffect(() => {
    if (data) {
      document.title = data.project + ' · 本地开发工作台'
      setSession(current => current ?? { id: data.sessions[0]?.id ?? crypto.randomUUID() })
    }
  }, [data])
  if (!data || !session) return <Feedback error={error} />
  return <>
    <Workbench key={session.id} state={data} session={session.id} initial={session.run}
      switchTo={(id, run) => setSession({ id, run })} configure={() => open(true)}
      offline={!!error} />
    {settings && <Settings data={data.settings} close={() => open(false)} />}
  </>
}

function Workbench({ state, session, initial, switchTo, configure, offline }: {
  state: LocalState; session: string; initial?: string; switchTo: (id: string, run?: string) => void; configure: () => void; offline: boolean
}) {
  const history = useLocal<LocalTrace>('session/' + session)
  const trace = history.data
  const { disconnected, stream } = useEvents(session)
  const turns = useMemo(() => trace ? conversation(trace) : [], [trace])
  const lastTurn = turns.at(-1)
  const messages = lastTurn?.status === 'running' && stream?.runId === lastTurn.id
    ? [...turns.slice(0, -1), { ...lastTurn, text: stream.text }] : turns
  const [tab, setTab] = useState<string>('执行追踪')
  const [selected, select] = useState(initial)
  const [input, setInput] = useState('')
  const [context, setContext] = useState('')
  const [expanded, expand] = useState(false)
  const [model, setModel] = useState<ModelSelection>()
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState<'run' | 'rerun'>()
  const last = trace?.runs.at(-1)
  const run = selected ?? last?.id
  const source = trace?.runs.find(r => r.id === run)?.source
  const active = state.sessions.find(s => s.id === session)
  const busy = !!submitting || active?.running
  const connected = !offline && !disconnected
  const ready = state.status === 'ready' && connected
  const { providers, defaultModel } = state.settings
  const selection = trace?.events.findLast(e => e.type === 'model/selection' || e.type === 'request/header')
  const previous = selection?.type === 'model/selection' ? selection.data : selection?.data.header.config
  const current = previous ?? defaultModel
  const available = current && providers.some(p => p.id === current.provider && p.models.some(m => m.id === current.model))
  const title = current ? (previous ? '会话 · ' : '默认 · ') + current.provider + ' / ' + current.model : '请选择模型'
  const canSend = ready && !busy && !!input.trim() && !!trace && !!(model || available)
  const inspect = useCallback((id: string) => { select(id); setTab('执行追踪') }, [])
  async function rerun() {
    if (!last || busy || !ready) return
    setSubmitting('rerun')
    setError('')
    try {
      const result = await api('rerun', { sessionId: session, runId: last.id, model })
      switchTo(result.sessionId)
    } catch (e) { setError(errorText(e)) }
    finally { setSubmitting(undefined) }
  }

  async function send() {
    if (!canSend) return
    let value
    try { if (context.trim()) value = JSON.parse(context) }
    catch { setError('context 必须是合法的 JSON。'); return }
    setSubmitting('run')
    select(undefined)
    setError('')
    setInput('')
    setContext('')
    try {
      await api('run', { sessionId: session, input, context: value, model })
      setModel(undefined)
    } catch (e) {
      setError(errorText(e))
      setInput(draft => draft || input)
      setContext(draft => draft || context)
    } finally { setSubmitting(undefined) }
  }
  return <main className="workbench">
    <header className="local-bar">
      <Brand /><span className="project truncate" title={state.project}>{state.project}</span>
      <button className="runtime" data-state={connected ? state.status : 'error'} onClick={() => setTab('插件与日志')}>
        <span className="dot" />{connected ? labels[state.status] : '连接已断开'}</button>
      <ModelSelect providers={providers} value={model ?? (!available ? current : null)} empty={title} onChange={setModel} disabled={busy} />
      <button className="btn btn-secondary" onClick={configure}><Settings2 />开发配置</button>
    </header>
    {state.error && <button className="load-error" onClick={() => setTab('插件与日志')}>Runtime 加载失败，已暂停调用。查看插件与日志</button>}
    <div className="panes">
      <section className="panel chat-pane" aria-label="对话">
        <div className="pane-topbar">
          <select className="select" aria-label="本地会话" value={session} onChange={e => switchTo(e.target.value)}>
            {!active && <option value={session}>新会话</option>}
            {state.sessions.map(s => <option key={s.id} value={s.id}>{s.running ? '执行中 · ' : ''}{s.input} · {short(s.id)}</option>)}
          </select>
          <button className="btn btn-ghost btn-sm" onClick={() => switchTo(crypto.randomUUID())}><MessageSquarePlus />新会话</button>
        </div>
        {source && <button className="source-run" onClick={() => switchTo(source.sessionId, source.runId)}>
          ← 回到原会话 · Run {short(source.runId)}</button>}
        {!trace ? <Feedback error={history.error} /> : <Messages turns={messages} selected={run} select={inspect}
          empty={<div className="chat-empty"><MessageSquarePlus size={32} strokeWidth={1.5} /><strong>开始调试 {state.project}</strong>
            {providers.length ? <span>选择模型后发送第一条消息。</span> : <><span>添加模型后即可试聊，也可以直接试跑工具。</span>
              <div className="row"><button className="btn btn-secondary btn-sm" onClick={configure}>配置模型</button>
                <button className="btn btn-ghost btn-sm" onClick={() => setTab('工具')}>试跑工具</button></div></>}
          </div>} />}
        <div className="chat-composer">
          {error && <div className="error" role="alert">{error}</div>}
          <div className="spread composer-tools">
            <button className="btn btn-sm btn-ghost" aria-expanded={expanded} onClick={() => expand(!expanded)}>
              <Braces />context{context.trim() && <span className="dot dot-accent" />}</button>
            {last ? <button className="btn btn-secondary btn-sm" title="从上一轮开始前派生新会话，写库等操作会再次真实执行"
              disabled={!ready || busy} onClick={rerun}><RotateCcw />{submitting === 'rerun' ? '正在准备…' : '重新执行'}</button> :
              <span className="muted">Enter 发送 · Shift + Enter 换行</span>}
          </div>
          {expanded && <label className="field">本轮 context (JSON)
            <textarea className="textarea mono" spellCheck={false} placeholder="{}" value={context} onChange={e => setContext(e.target.value)} />
          </label>}
          <div className="composer-row">
            <textarea rows={1} className="composer-input" aria-label="消息" placeholder="输入消息…" value={input}
              onChange={e => setInput(e.target.value)} onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
              }} />
            {submitting !== 'rerun' && last?.status === 'running' ? <button className="btn btn-danger send-btn" aria-label="停止当前运行"
              onClick={() => api('cancel', { sessionId: session, runId: last.id }).catch(e => setError(errorText(e)))}><Square /></button> :
              <button className="btn btn-primary send-btn" aria-label="发送消息" disabled={!canSend} onClick={send}><ArrowUp /></button>}
          </div>
        </div>
      </section>
      <section className="panel inspect" aria-label="调试">
        <nav className="local-tabs">{tabs.map(([name, Icon]) => <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
          <Icon size={16} />{name}</button>)}</nav>
        <div hidden={tab !== '执行追踪'} className="inspect-view">{trace && <Trace trace={trace} run={run} />}</div>
        {tab === '提示词' && trace && <Prompts key={run} trace={trace} run={run} />}
        <div hidden={tab !== '工具'} className="inspect-view"><Tools state={state} /></div>
        {tab === '插件与日志' && <Plugins state={state} />}
      </section>
    </div>
  </main>
}

createRoot(document.getElementById('root')!).render(<QueryClientProvider client={cache}><App /></QueryClientProvider>)
