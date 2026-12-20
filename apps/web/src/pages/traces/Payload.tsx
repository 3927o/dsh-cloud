import { useState } from 'react'
import { expandAssistantStream } from '@deepseek-ai/dsh-llm/assistant-stream'
import type { Message } from '@deepseek-ai/dsh-llm/types'
import { CopyButton } from '../../ui'
import type { EventNode } from './events'

export function Json({ title, value, literal = false }: { title: string; value: unknown; literal?: boolean }) {
  const text = literal ? String(value) : JSON.stringify(value, null, 2)
  return <div className="terminal-box">
    <div className="terminal-header"><span className="mono">{title}</span><CopyButton dark label={'复制 ' + title} text={text} /></div>
    <pre className="terminal-body">{text}</pre>
  </div>
}

export function Content({ blocks }: { blocks: Message['content'] }) {
  return blocks.map((block, i) => {
    if (block.type === 'text' || block.type === 'reasoning') return <div key={i} className="trace-prose">
      {block.type === 'reasoning' && <strong className="muted">推理</strong>}{block.text}
    </div>
    return <Json key={i} title={block.type === 'tool-call' ? block.name : block.type} value={block} />
  })
}

export function RawEvent({ node }: { node: EventNode }) {
  const [expanded, setExpanded] = useState(false)
  const { event, attempt } = node
  const stream = event.type === 'assistant/message' || event.type === 'assistant/attempt' ? event.data.stream : null
  return <div className="trace-stack">
    <Json title={`Raw SessionEvent · #${event.seq} ${event.type}`} value={event} />
    {attempt?.streamError ? <span className="error">流式帧无法展开，{attempt.streamError}</span> : stream && <>
      <button className="btn btn-secondary btn-sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起流式帧' : '展开流式帧'}
      </button>
      {expanded && <Json title="Stream · Runtime 接收时间" value={expandAssistantStream(stream)} />}
    </>}
  </div>
}
