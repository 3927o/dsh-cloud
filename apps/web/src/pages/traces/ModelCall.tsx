import { useMemo } from 'react'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { Meta } from '../../ui'
import { clock, duration } from './events'
import { modelRequest, type Attempt, type Settlement } from './model'
import { Content, Json } from './Payload'

export function ModelRequest({ attempt, events, before }: { attempt: Attempt; events: SessionEvent[]; before: number }) {
  const request = useMemo(() => {
    try { return modelRequest(events, before) }
    catch (error) { return { error: String(error) } }
  }, [events, before])
  const header = attempt.header?.data.header
  return <div className="trace-stack">
    {header ? <>
      <Json title={'调用配置 · #' + attempt.header!.seq} value={{ config: header.config, adapterDefaults: header.adapterDefaults }} />
      <details className="trace-fold">
        <summary>工具 Schema · {header.tools?.length ?? 0}</summary>
        <Json title="tools" value={header.tools ?? []} />
      </details>
    </> : <span className="muted">未记录请求头</span>}
    {'error' in request ? <div className="error" role="alert">无法还原本次请求，请查看原始事件。{request.error}</div> : <>
      <strong>模型消息 · {request.messages.length}</strong>
      {request.messages.map(({ seq, message }) => <details className="trace-fold" key={seq} open={seq >= attempt.newFrom}>
        <summary><span className="mono">#{seq} {message.role}</span>
          {seq >= attempt.newFrom && <span className="pill pill-accent">本步新增</span>}
        </summary>
        <Content blocks={message.content} />
      </details>)}
      {request.replacements.length > 0 && <strong>上下文替换记录</strong>}
      {request.replacements.map(({ start, end, seq, shadowedSeqs }) => <details className="trace-fold" key={seq}>
        <summary>#{start}–#{end} → #{seq}</summary>
        <Json title="替换前 · 原始事件" value={shadowedSeqs.map(id => events[id])} />
        <Json title="替换后" value={events[seq]} />
      </details>)}
    </>}
  </div>
}

function Usage({ attempt }: { attempt: Attempt }) {
  const { usage } = attempt
  const config = attempt.header?.data.header.config
  const context = attempt.context?.data
  const capacity = context && context.provider === config?.provider && context.model === config.model ? context.contextWindow : undefined
  if (!usage) return <div className="muted">未记录 Token 用量</div>
  const total = usage.totalTokens
  return <div className="trace-stack">
    <strong>Token 用量</strong>
    <div className="trace-meta">
      <Meta label="未缓存输入">{usage.inputTokens}</Meta>
      <Meta label="缓存读取">{usage.cacheReadTokens ?? '—'}</Meta>
      <Meta label="缓存写入">{usage.cacheWriteTokens ?? '—'}</Meta>
      <Meta label="推理">{usage.reasoningTokens ?? '—'}</Meta>
      <Meta label="输出">{usage.outputTokens}</Meta>
      <Meta label="总计">{total ?? '—'}</Meta>
    </div>
    {capacity && total != null && <div className="trace-window">
      <div className="spread"><span>上下文窗口</span><span className="tnum">{total} / {capacity} · {(total / capacity * 100).toFixed(2)}%</span></div>
      <meter min={0} max={capacity} value={total} aria-label="上下文窗口占用" />
    </div>}
  </div>
}

export function ResponseTiming({ attempt, event }: { attempt: Attempt; event: Settlement }) {
  const { blocks, content, first, finish, start } = attempt
  return <div className="trace-stack">
    <div className="trace-meta">
      <Meta label="尝试起点">{start == null ? '—' : clock(start)}</Meta>
      <Meta label="首个输出">{first == null ? '—' : clock(first)}</Meta>
      {first != null && start != null && <Meta label="等待首个输出">{duration(start, first)}</Meta>}
      <Meta label="记录完成">{clock(event.time)}</Meta>
      {finish && <Meta label="结束原因">{finish.kind}</Meta>}
    </div>
    {attempt.streamError && <div className="error">无法解析流式帧。{attempt.streamError}</div>}
    {event.type === 'assistant/message' && event.data.interrupted && <span className="error">输出中断</span>}
    {finish && 'failure' in finish && <Json title="失败原因" value={finish.failure} />}
    {blocks.length > 0 && <div className="trace-blocks">
      {blocks.map(({ kind, index, start, end }) => <div key={index}>
        <span>{kind} · {index}</span>
        <span className="tnum">{clock(start)}{end != null && ' – ' + clock(end)}</span>
        <span className="tnum">{end == null ? '时间点' : duration(start, end)}</span>
      </div>)}
    </div>}
    <div className="muted">等待包含请求准备时间。各块显示 Runtime 收到首末增量的时间，单个增量只标时间点。</div>
    <Usage attempt={attempt} />
    <strong>模型输出</strong>
    {content.length ? <Content blocks={content} /> : <span className="muted">没有记录输出内容</span>}
  </div>
}
