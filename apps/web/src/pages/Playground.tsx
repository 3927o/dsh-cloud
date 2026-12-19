import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Activity, ArrowDown, ArrowUp, ChevronRight, KeyRound, Layers, MessageSquare, MessageSquarePlus, SlidersHorizontal, Square } from 'lucide-react'
import { isTerminalRun, type AgentModels } from '@dsh-cloud/contracts'
import { ModelSelect } from './Models'
import { useAdmin, useApi, useKeys, type Agent } from '../api'
import { useConversation, type Frame, type Turn } from '../useConversation'
import { CopyButton, EmptyState, Feedback, IconButton, PageHeader, short } from '../ui'
import './playground.css'

const MessageMarkdown = lazy(() => import('./MessageMarkdown'))
type Chat = ReturnType<typeof useConversation>

export function Playground({ agent, visible }: { agent: Agent; visible: boolean }) {
  const [session, reset] = useState(0)
  return <Conversation key={session} agent={agent} visible={visible} reset={() => reset(s => s + 1)} />
}

function Conversation({ agent, visible, reset }: { agent: Agent; visible: boolean; reset: () => void }) {
  // 切到配置页时保留当前会话。切换 Agent 时，工作区的 key 会卸载旧会话和订阅。
  const chat = useConversation()
  if (!visible) return null
  return <div className="page-container playground-page">
    <PageHeader title="Playground" subtitle={agent.name + ' 的对话调试与实时事件'}>
      {chat.session && <button className="btn btn-secondary" disabled={chat.busy && !chat.disconnected} onClick={reset}>
        <MessageSquarePlus />新会话
      </button>}
    </PageHeader>
    {!agent.activeVersionId ? <EmptyState icon={Layers} title="还没有激活的版本" hint="上传 Profile 并激活预检通过的版本后，即可开始调试。">
      <Link className="btn btn-primary" to={'/versions/' + agent.id}>前往版本管理</Link></EmptyState>
      : <Session agent={agent} chat={chat} />}
  </div>
}

function Session({ agent, chat }: { agent: Agent; chat: Chat }) {
  const api = useApi()
  const cache = useQueryClient()
  const keys = useKeys(agent.id)
  const issue = useMutation({
    mutationFn: () => api.admin(`/agents/${agent.id}/api-keys`, 'POST', { name: 'playground-debug' }),
    onSuccess: () => cache.invalidateQueries(),
  })
  if (keys.error || keys.isPending) return <Feedback error={keys.error} />
  const key = keys.data.find(item => item.key)?.key
  if (!key) return <EmptyState icon={KeyRound} title="需要可用的 API Key"
    hint="调试将通过 /v1 调用当前 Agent。生成的密钥可以在运行配置中查看或吊销。">
    <button className="btn btn-primary" disabled={issue.isPending} onClick={() => issue.mutate()}>
      {issue.isPending ? '正在生成…' : '生成调试密钥'}</button>
    {issue.error && <div role="alert" className="error">{issue.error.message}</div>}
  </EmptyState>
  return <>
    <section className="panel chat-pane" aria-label="对话">
      <div className="pane-topbar">
        <div className="row">
          <MessageSquare size={17} />
          <strong title={chat.session}>{chat.session ? short(chat.session) : '新会话'}</strong>
          <span className="code-chip" title={agent.activeVersionId ?? ''}>版本 {short(agent.activeVersionId)}</span>
        </div>
        {chat.busy && <IconButton label="停止当前运行" className="is-bordered is-danger"
          disabled={chat.submitting || chat.stopping} onClick={() => chat.cancel(key)}><Square /></IconButton>}
      </div>
      <Messages turns={chat.turns} />
      <Composer agent={agent} chat={chat} send={() => chat.send(key)} />
    </section>
    <Inspector key={chat.last?.id} frames={chat.frames} last={chat.last} resume={chat.disconnected ? () => chat.resume(key) : undefined} />
  </>
}

const Messages = memo(function Messages({ turns }: { turns: Turn[] }) {
  const box = useRef<HTMLDivElement>(null)
  const [following, setFollowing] = useState(true)
  useEffect(() => {
    const el = box.current!
    if (!following) return
    // 流式文本、Markdown 或输入框高度改变时，只在用户留在底部的情况下跟随。
    const scroll = () => { el.scrollTop = el.scrollHeight }
    scroll()
    const observer = new ResizeObserver(scroll)
    observer.observe(el)
    observer.observe(el.firstElementChild!)
    return () => observer.disconnect()
  }, [following])
  useEffect(() => { setFollowing(true) }, [turns.length])
  return <div className="message-area">
    <div ref={box} className="chat-messages" onScroll={e => {
      const el = e.currentTarget
      if (el.clientHeight) setFollowing(el.scrollHeight - el.clientHeight - el.scrollTop < 40)
    }}>
      <div className="message-list">
        {!turns.length && <div className="chat-empty">
          <MessageSquarePlus size={30} strokeWidth={1.5} /><strong>开始调试</strong>
          <span>发送第一条消息，在事件流中查看运行过程。</span>
        </div>}
        {turns.map(turn => <Message key={turn.id} turn={turn} />)}
      </div>
    </div>
    {!following && <button className="btn btn-sm btn-secondary jump-latest" onClick={() => setFollowing(true)}><ArrowDown />回到最新消息</button>}
  </div>
})

const MessageText = memo(function MessageText({ text }: { text: string }) {
  return <div className="markdown">
    <Suspense fallback={<span className="markdown-source">{text}</span>}>
      <MessageMarkdown>{text}</MessageMarkdown>
    </Suspense>
  </div>
})

const Message = memo(function Message({ turn }: { turn: Turn }) {
  return <>
    <div className="msg-user"><MessageText text={turn.input} /></div>
    <div className="msg-assistant-wrap">
      {turn.tools.map((tool, i) => <details className="tool-call-card" key={i}>
        <summary className="tool-call-head mono">{tool.name}</summary>
        <pre className="tool-call-json">{JSON.stringify(tool, null, 2)}</pre>
      </details>)}
      <div className="msg-assistant">
        <div className="msg-assistant-meta mono"><span title={turn.id}>{short(turn.id)}</span>
          {turn.model && <span>{turn.model.provider} / {turn.model.model}</span>}
          <span>{turn.duration == null ? (turn.status === 'queued' ? '排队中' : '执行中') : `首字 ${turn.firstText == null ? '—' : turn.firstText + 'ms'} · ${turn.duration}ms`}</span>
        </div>
        <MessageText text={turn.text} />
        {turn.status === 'failed' && <div className="error">{turn.error || '运行失败'}</div>}
        {turn.status === 'cancelled' && <div className="muted">已停止</div>}
      </div>
    </div>
  </>
})

function Composer({ agent, chat, send }: { agent: Agent; chat: Chat; send: () => void }) {
  const { data, error } = useAdmin<AgentModels>('/agents/' + agent.id + '/models')
  const initial = data?.defaultModel
  const empty = chat.turns.some(turn => turn.model) ? '沿用会话选择' : initial ? '默认 · ' + initial.provider + ' / ' + initial.model : '请选择模型'
  const [expanded, expand] = useState(false)
  return <div className="chat-composer">
    {chat.error && <div className="error" role="alert">{chat.error}
      {chat.disconnected && ' 请在事件流中点击「继续接收」。'}</div>}
    {chat.stopping && <span className="muted">已请求停止，等待运行结果…</span>}
    {error && <div className="error" role="alert">模型目录加载失败，{error.message}</div>}
    <div className="spread composer-tools">
      <ModelSelect providers={data?.providers ?? []} value={chat.model} onChange={chat.setModel} disabled={chat.busy}
        empty={empty} />
      <button className="btn btn-ghost btn-sm" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        <SlidersHorizontal />请求参数{(chat.requestId || chat.context.trim()) && <span className="dot dot-accent" aria-label="已设置参数" />}
      </button>
      <span className="muted">Enter 发送 · Shift + Enter 换行</span>
    </div>
    {expanded && <div className="context-drawer">
      <label className="field">context (JSON)
        <textarea className="textarea mono" placeholder="{}" spellCheck={false} value={chat.context} onChange={e => chat.setContext(e.target.value)} />
      </label>
      <label className="field">requestId
        <input className="input mono" placeholder="默认自动生成" maxLength={128} value={chat.requestId} onChange={e => chat.setRequestId(e.target.value)} />
        <span className="field-hint">相同 ID 与入参会复用原 Run</span>
      </label>
    </div>}
    <div className="composer-row">
      <textarea rows={1} className="composer-input" aria-label="消息" placeholder="输入消息，支持 Markdown…" value={chat.input} readOnly={chat.submitting}
        onChange={e => chat.setInput(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            send()
          }
        }} />
      <button className="btn btn-primary send-btn" disabled={!chat.input.trim() || chat.busy} aria-label="发送消息" onClick={send}><ArrowUp /></button>
    </div>
  </div>
}

const Inspector = memo(function Inspector({ frames, last, resume }: { frames: Frame[]; last?: Turn; resume?: () => void }) {
  const [selected, setSelected] = useState<number>()
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (selected == null) list.current!.scrollTop = list.current!.scrollHeight
  }, [frames, selected])
  useEffect(() => {
    const el = list.current!
    const observer = new ResizeObserver(() => {
      if (selected == null) {
        el.scrollTop = el.scrollHeight
        return
      }
      // 分栏切换时只滚动事件列表，避免把整页从对话区拉走。
      const pinned = el.querySelector('[aria-pressed="true"]')
      if (!pinned) return
      const row = pinned.getBoundingClientRect()
      const bounds = el.getBoundingClientRect()
      if (row.top < bounds.top) el.scrollTop += row.top - bounds.top
      else if (row.bottom > bounds.bottom) el.scrollTop += row.bottom - bounds.bottom
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [selected])
  const event = frames.find(f => f.event.seq === selected)?.event ?? frames.at(-1)?.event
  const payload = event ? JSON.stringify(event, null, 2) : ''
  const terminal = last && isTerminalRun(last.status) ? last.status : 'completed'
  const steps = ['queued', 'running', terminal] as const
  const labels = { queued: '排队', running: '执行', completed: '完成', failed: '失败', cancelled: '已停止' }
  const index = last ? steps.indexOf(last.status) : -1
  return <aside className="panel sse-pane" aria-label="事件流">
    <div className="pane-topbar">
      <div className="row"><Activity size={17} /><strong>事件流</strong>
        <span className="muted tnum">{frames.length} 条</span>
      </div>
      {resume && <button className="btn btn-sm btn-secondary" onClick={resume}>继续接收</button>}
      {!resume && selected != null && <button className="btn btn-ghost btn-sm" onClick={() => setSelected(undefined)}>跟随最新</button>}
      <div className="run-state-bar">
        <div className="state-steps">{steps.map((s, i) => <span key={s} title={s} aria-current={index === i ? 'step' : undefined}
          className={'state-step ' + (index < i ? '' : i < index ? 'is-done' : i < 2 ? 'is-running' : terminal === 'completed' ? 'is-done' : 'is-cancelled')}>
          {i > 0 && <ChevronRight size={14} />}{labels[s]}</span>)}</div>
        {last?.firstText != null && <span className="mono muted">TTFT {last.firstText}ms</span>}
      </div>
    </div>
    <div ref={list} className="sse-frames">
      {!frames.length && <div className="chat-empty"><Activity size={24} strokeWidth={1.5} />等待运行事件</div>}
      {frames.map(({ event: frame, elapsed, summary }) => <button key={frame.seq}
        className={'sse-frame-btn' + (event === frame ? ' is-selected' : '')}
        aria-pressed={selected === frame.seq} onClick={() => setSelected(selected === frame.seq ? undefined : frame.seq)}>
        <span className="row truncate"><span className="mono muted">#{frame.seq}</span>
          <span className="code-chip">{frame.type}</span><span className="truncate">{summary}</span></span>
        <span className="mono muted">{elapsed}ms</span>
      </button>)}
    </div>
    {event && <div className="sse-payload-panel">
      <div className="terminal-header"><span className="mono">Payload</span>
        <div className="row mono">id: {event.seq}<CopyButton dark label="复制 Payload" text={payload} /></div>
      </div>
      <pre key={event.seq} className="sse-payload-pre">{payload}</pre>
    </div>}
  </aside>
})
