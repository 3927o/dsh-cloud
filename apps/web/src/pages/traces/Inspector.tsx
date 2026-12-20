import { useState } from 'react'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { TraceRun } from '@dsh-cloud/contracts'
import { CopyButton, date, Meta, short } from '../../ui'
import { clock, duration, eventId, statusText, type EventNode, type TraceNode } from './events'
import { ModelRequest, ResponseTiming } from './ModelCall'
import { Content, Json, RawEvent } from './Payload'

function RunInfo({ run }: { run: TraceRun }) {
  return <div className="trace-stack">
    <div className="spread">
      <strong className="row mono">Run {short(run.id)}<CopyButton label="复制 Run ID" text={run.id} /></strong>
      <span className="trace-status" data-status={run.status}>{statusText[run.status]}</span>
    </div>
    {run.error && <span className="error">{run.error}</span>}
    <div className="trace-meta">
      <Meta label="提交">{date(run.createdAt)}</Meta>
      <Meta label="排队">{duration(run.createdAt, run.startedAt)}</Meta>
      <Meta label="开始">{run.startedAt == null ? '—' : date(run.startedAt)}</Meta>
      <Meta label="结束">{run.finishedAt == null ? '—' : date(run.finishedAt)}</Meta>
      <Meta label="显式选模">{run.model ? run.model.provider + ' / ' + run.model.model : '未指定'}</Meta>
      <Meta label="原生事件">{run.seqStart == null ? '—' : `#${run.seqStart} – #${run.seqEnd}`}</Meta>
    </div>
    <Meta label="版本"><span className="mono">{run.agentVersionId}</span></Meta>
    <Meta label="requestId"><span className="mono">{run.requestId ?? '—'}</span></Meta>
    <Meta label="输入"><div className="trace-prose">{run.input}</div></Meta>
    <Json title="context" value={run.context} />
    <details className="trace-fold"><summary>平台 Run 原始记录</summary><Json title="Run" value={run} /></details>
  </div>
}

function Arguments({ text }: { text: string }) {
  const [pretty, setPretty] = useState(false)
  let formatted: string | undefined
  let error: string | undefined
  if (pretty) {
    try { formatted = JSON.stringify(JSON.parse(text), null, 2) }
    catch (cause) { error = '参数不是有效的 JSON，已保留原始参数串。' + String(cause) }
  }
  return <>
    <div className="spread"><strong>工具参数</strong>
      <button className="btn btn-sm btn-secondary" onClick={() => setPretty(!pretty)}>{pretty ? '原始参数串' : '格式化 JSON'}</button>
    </div>
    {error && <span className="error">{error}</span>}
    <Json title="arguments" value={formatted ?? text} literal />
  </>
}

function ToolInfo({ node }: { node: EventNode }) {
  const related = [node.event, ...node.links]
  const call = related.find(e => e.type === 'tool/call')
  const result = related.find(e => e.type === 'tool/result')
  return <div className="trace-stack">
    <strong>{call?.data.name ?? '工具结果'}</strong>
    <div className="trace-meta">
      <Meta label="发起调用">{call ? clock(call.time) : '—'}</Meta>
      <Meta label="结果提交">{result ? clock(result.time) : '—'}</Meta>
      <Meta label="调用至结果提交">{duration(call?.time, result?.time)}</Meta>
    </div>
    <span className="muted">并行工具按调用顺序提交结果，此区间可能包含等待其他工具的时间。</span>
    <Meta label="callId">{call?.data.callId ?? result?.data.message.toolCallId}</Meta>
    {call && <Arguments text={call.data.arguments} />}
    {result && <>
      <strong className={result.data.message.isError ? 'error' : ''}>{result.data.message.isError ? '工具报错' : '工具结果'}</strong>
      <Content blocks={result.data.message.content} />
      {result.data.error && <Json title="error" value={result.data.error} />}
      {result.data.meta !== undefined && <Json title="meta" value={result.data.meta} />}
    </>}
  </div>
}

function EventInfo({ node, events }: { node: EventNode; events: SessionEvent[] }) {
  const { event, links } = node
  if (event.type === 'tool/call' || (event.type === 'tool/result' && event.surfaceOp === 'append')) return <ToolInfo node={node} />
  if (event.type === 'llm/retry' || event.type === 'llm/retry-started') {
    const pair = [event, ...links]
    const planned = pair.find(e => e.type === 'llm/retry')
    const started = pair.find(e => e.type === 'llm/retry-started')
    return <div className="trace-stack">
      <div className="trace-meta">
        <Meta label="计划等待">{planned ? planned.data.delayMs + ' ms' : '—'}</Meta>
        <Meta label="实际等待">{duration(planned?.time, started?.time)}</Meta>
      </div>
      {planned && <Json title="失败原因" value={planned.data.failure} />}
      <RawEvent node={node} />
    </div>
  }
  const type: string = event.type
  if (type === 'compaction/start' || type === 'compaction/end') {
    const start = type === 'compaction/start' ? event : links[0]
    const end = type === 'compaction/end' ? event : links[0]
    return <div className="trace-stack">
      <Meta label="上下文压缩">{duration(start?.time, end?.time)}</Meta>
      {start && <Json title="压缩开始" value={start} />}
      {start && end && <Json title="压缩期间的事件" value={events.slice(start.seq + 1, end.seq)} />}
      {end && <Json title="压缩结束" value={end} />}
    </div>
  }
  return <>{type.startsWith('plugin:') && <strong>插件记录</strong>}<RawEvent node={node} /></>
}

export function Inspector({ node, events, raw, jump }: {
  node: TraceNode; events: SessionEvent[]; raw: boolean; jump: (id: string) => void
}) {
  const [tab, setTab] = useState('Response & Timing')
  if (!node.event) return <RunInfo run={node.run} />
  if (raw) return <RawEvent node={node} />
  const { event, attempt, links, step, turn, run } = node
  return <div className="trace-stack">
    <div className="trace-location muted">
      {run ? <button className="trace-jump mono" onClick={() => jump(run.id)}>Run {short(run.id)}</button> : '未归属 Run'}
      {turn != null && <span>Turn {turn}</span>}{step != null && <span>Step {step}</span>}
      <span className="mono">#{event.seq} {event.type}</span>
      <span className="tnum">{clock(event.time)}</span>
    </div>
    {links.length > 0 && <div className="trace-location">{links.map(e =>
      <button className="trace-jump" key={e.seq} onClick={() => jump(eventId(e))}>
        → #{e.seq} {e.type === 'tool/call' ? e.data.name : e.type}
      </button>)}</div>}
    {attempt && (event.type === 'assistant/message' || event.type === 'assistant/attempt') ? <>
      {attempt.header && <strong>{attempt.header.data.header.config.provider} / {attempt.header.data.header.config.model} · 尝试 {attempt.number}</strong>}
      <div className="trace-tabs">
        {['Model Request', 'Response & Timing', 'Raw'].map(label => <button key={label}
          aria-pressed={tab === label} onClick={() => setTab(label)}>{label}</button>)}
      </div>
      {tab === 'Model Request' ? <ModelRequest events={events} before={event.seq} attempt={attempt} /> :
        tab === 'Response & Timing' ? <ResponseTiming event={event} attempt={attempt} /> : <RawEvent node={node} />}
    </> : <EventInfo node={node} events={events} />}
  </div>
}
