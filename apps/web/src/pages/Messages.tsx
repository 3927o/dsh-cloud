import { lazy, memo, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, MessageSquarePlus } from 'lucide-react'
import type { Turn } from '../conversation'
import { short } from '../ui'
import './playground.css'

const MessageMarkdown = lazy(() => import('./MessageMarkdown'))
export const Messages = memo(function Messages({ turns, empty, select, selected }: {
  turns: Turn[]; empty?: ReactNode; select?: (id: string) => void; selected?: string
}) {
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
        {!turns.length && (empty ?? <div className="chat-empty">
          <MessageSquarePlus size={30} strokeWidth={1.5} /><strong>开始调试</strong>
          <span>发送第一条消息，在事件流中查看运行过程。</span>
        </div>)}
        {turns.map(turn => <Message key={turn.id} turn={turn} select={select} selected={turn.id === selected} />)}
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

const Message = memo(function Message({ turn, select, selected }: { turn: Turn; select?: (id: string) => void; selected?: boolean }) {
  return <>
    <div className="msg-user"><MessageText text={turn.input} /></div>
    <div className="msg-assistant-wrap">
      {turn.tools.map((tool, i) => <details className="tool-call-card" key={i}>
        <summary className="tool-call-head mono">{tool.name}</summary>
        <pre className="tool-call-json">{JSON.stringify(tool, null, 2)}</pre>
      </details>)}
      <div className="msg-assistant" data-selected={selected} onClick={select ? e => {
        if (!(e.target as Element).closest('a, button') && !getSelection()?.toString()) select(turn.id)
      } : undefined}>
        <div className="msg-assistant-meta mono">{select ? <button type="button" className="trace-link" onClick={() => select(turn.id)}>查看追踪 · {short(turn.id)}</button> :
            <span title={turn.id}>{short(turn.id)}</span>}
          {turn.model && <span>{turn.model.provider} / {turn.model.model}</span>}
          <span>{turn.duration == null ? (turn.status === 'failed' ? '已中断' : turn.status === 'queued' ? '排队中' : '执行中') : `${turn.firstText == null ? '' : '首字 ' + turn.firstText + 'ms · '}${turn.duration}ms`}</span>
        </div>
        <MessageText text={turn.text} />
        {turn.status === 'failed' && <div className="error">{turn.error || '运行失败'}</div>}
        {turn.status === 'cancelled' && <div className="muted">已停止</div>}
      </div>
    </div>
  </>
})
