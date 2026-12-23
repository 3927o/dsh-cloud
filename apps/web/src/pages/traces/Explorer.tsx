import { useEffect, useMemo, useRef, useState } from 'react'
import { Braces, ListTree, Workflow } from 'lucide-react'
import type { SessionTrace } from '@dsh-cloud/contracts'
import { CopyButton, short } from '../../ui'
import { eventId, isCore, statusText, traceNodes, type EventNode, type TraceNode } from './events'
import { Timeline } from './Timeline'
import { Inspector } from './Inspector'
import { Json } from './Payload'

function nodeLabel({ event, attempt, links }: EventNode) {
  if (attempt) return '尝试 ' + attempt.number + ' · ' + (attempt.header?.data.header.config.model ?? '未知模型')
  switch (event.type) {
    case 'turn/start': return 'Turn ' + event.data.turn
    case 'step/start': return 'Step ' + event.data.step
    case 'tool/call': return event.data.name
    case 'tool/result': return event.surfaceOp !== 'append' ? '上下文替换' : event.data.message.isError ? '工具报错' : '结果提交'
    case 'llm/retry': return '第 ' + event.data.retry + ' 次重试'
    default: return links.length ? '关联事件' : ''
  }
}

function Row({ node, raw }: { node: TraceNode; raw: boolean }) {
  if (!node.event) return <span className="spread">
    <strong className="row"><Workflow size={15} />Run <span className="mono">{short(node.run.id)}</span></strong>
    <span className="trace-status" data-status={node.run.status}>{statusText[node.run.status]}</span>
  </span>
  const { event, links, turn, step } = node
  const nested = !raw && step != null && event.type !== 'step/start'
  const error = event.type === 'llm/retry' || (event.type === 'tool/result' && event.data.message.isError)
  const label = !raw && nodeLabel(node)
  return <span className="trace-line" data-nested={nested} data-error={error}>
    <span className="mono">{node.id}</span>
    <span>
      <span className="mono">{event.type}</span>
      {(label || !node.run || raw && turn != null) && <span className="trace-caption">
        {raw && turn != null && `Turn ${turn}${step == null ? '' : ' · Step ' + step}`}
        {label && <strong>{label}</strong>}
        {!raw && links.map(link => <span key={link.seq} className="mono">{eventId(link)}</span>)}
        {!node.run && <span>未归属</span>}
      </span>}
    </span>
  </span>
}

function NodeList({ nodes, raw, selected, select, header }: {
  nodes: TraceNode[]; raw: boolean; selected?: string; select: (id: string) => void; header: boolean
}) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = list.current!
    const active = box.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!active) return
    const top = active.offsetTop
    if (top < box.scrollTop || top + active.clientHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = top - box.clientHeight / 3
    }
  }, [selected, raw, nodes])
  return <div ref={list} className="trace-nodes" aria-label={raw ? '原始事件' : '执行树'}>
    {header && <button aria-pressed={selected === 'header'} className="mono" onClick={() => select('header')}>Session Header</button>}
    {nodes.map(node => <button key={node.id} data-type={node.event?.type ?? 'run'} aria-pressed={selected === node.id}
      onClick={() => select(node.id)}><Row node={node} raw={raw} /></button>)}
    {!nodes.length && !header && <p className="feedback">暂无记录</p>}
  </div>
}

export function Explorer({ trace, initialRunId = '' }: { trace: SessionTrace; initialRunId?: string }) {
  const [runId, setRunId] = useState(initialRunId)
  const [raw, setRaw] = useState(false)
  const [core, setCore] = useState(false)
  const [choice, setChoice] = useState<string>()
  const inspector = useRef<HTMLElement>(null)
  const all = useMemo(() => traceNodes(trace), [trace])
  const scope = useMemo(() => runId ? all.filter(n => n.run?.id === runId) : all, [all, runId])
  const nodes = useMemo(() => scope.filter(n => raw ? !!n.event : !core || isCore(n)), [scope, raw, core])
  const lastRun = runId || trace.runs.at(-1)?.id
  const target = nodes.find(n => n.id === lastRun)
  const lastCall = target?.run?.status === 'completed'
    ? nodes.findLast(n => n.event && n.run?.id === lastRun && n.attempt) : undefined
  const current = nodes.find(n => n.id === choice) ?? lastCall ?? target ?? nodes.at(-1)
  const hasHeader = raw && !!trace.header
  const selected = hasHeader && (choice === 'header' || !current) ? 'header' : current?.id
  function jump(id: string) {
    if (!scope.some(n => n.id === id)) setRunId('')
    setChoice(id)
  }
  function inspect(id: string) {
    setChoice(id)
    // 单列视图里检视器位于执行树下方，点击后将它带入视口。
    if (inspector.current!.getBoundingClientRect().top > window.innerHeight - 120) {
      requestAnimationFrame(() => inspector.current?.scrollIntoView({ block: 'start' }))
    }
  }

  return <>
    <div className="trace-toolbar">
      <div className="row mono" title={trace.sessionId}>{short(trace.sessionId)}<CopyButton label="复制会话 ID" text={trace.sessionId} /></div>
      <select className="select" aria-label="筛选 Run" value={runId} onChange={e => { setRunId(e.target.value); setChoice(undefined) }}>
        <option value="">全部 Run（{trace.runs.length}）</option>
        {trace.runs.map((run, i) => <option key={run.id} value={run.id}>{i + 1} · {short(run.id)} · {statusText[run.status]}</option>)}
      </select>
      <div className="segmented">
        <button className={'segmented-btn' + (!raw ? ' is-active' : '')} aria-pressed={!raw}
          onClick={() => { if (current && !isCore(current)) setCore(false); setRaw(false) }}><ListTree />执行树</button>
        <button className={'segmented-btn' + (raw ? ' is-active' : '')} aria-pressed={raw}
          onClick={() => { setChoice(selected); setRaw(true) }}><Braces />Raw</button>
      </div>
    </div>
    {!raw && <Timeline nodes={nodes} selected={selected} select={inspect} />}
    <div className="trace-lower">
      <section className="trace-tree">
        <div className="spread trace-section-title">
          <strong>{raw ? '原始事件' : '执行树'}</strong>
          {raw ? <span className="muted tnum">{nodes.length} 条</span> :
            <label><input type="checkbox" checked={core} onChange={e => setCore(e.target.checked)} />仅核心调用</label>}
        </div>
        <NodeList nodes={nodes} raw={raw} selected={selected} select={inspect} header={hasHeader} />
      </section>
      <section className="trace-inspector" key={selected} ref={inspector} aria-label="检视器">
        {selected === 'header' ? <Json title="Session Header" value={trace.header} /> : current ?
          <Inspector node={current} events={trace.events} raw={raw} jump={jump} /> :
          <p className="feedback">{raw ? '暂无会话事件' : '暂无 Run 记录'}</p>}
      </section>
    </div>
  </>
}
