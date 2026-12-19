import { useEffect, useRef, useState } from 'react'
import { isTerminalRun, type ModelSelection, type RunEvent, type RunStatus } from '@dsh-cloud/contracts'
import { useApi } from './api'
import { errorText } from './ui'

interface Block { type: string; text?: string; name?: string; arguments?: string }
export interface Turn {
  id: string
  input: string
  text: string
  model?: ModelSelection
  tools: Block[]
  status: RunStatus
  started: number
  firstText?: number
  duration?: number
  error?: string
}
export interface Frame { event: RunEvent; elapsed: number; summary: string }

// SSE 中的文本增量用于实时展示，持久化的 assistant/message 是这一轮的最终内容。
function consume(turn: Turn, event: RunEvent, elapsed: number): Frame {
  const { type, data } = event
  let summary = ''
  if (type === 'run.started') turn.status = 'running'
  else if (type === 'assistant.stream') {
    const frame = data as { type: string; chunk?: Block }
    summary = frame.chunk?.type ?? frame.type
    if (frame.type === 'start') turn.text = ''
    if (frame.chunk?.type === 'text-delta') {
      turn.firstText ??= elapsed
      turn.text += frame.chunk.text
    }
  } else if (type === 'session.event') {
    const item = data as { type: string; data: { header: { config: ModelSelection }; message: { content: Block[] } } }
    summary = item.type
    if (item.type === 'request/header') {
      const { provider, model } = item.data.header.config
      turn.model = { provider, model }
    }
    if (item.type === 'assistant/message') {
      const blocks = item.data.message.content
      turn.text = blocks.filter(b => b.type === 'text').map(b => b.text).join('')
      turn.tools = turn.tools.concat(blocks.filter(b => b.type === 'tool-call'))
    }
  } else {
    turn.status = type === 'run.completed' ? 'completed' : type === 'run.cancelled' ? 'cancelled' : 'failed'
    turn.duration = elapsed
    if (event.type === 'run.failed') turn.error = event.data.error
  }
  return { event, elapsed, summary }
}

export function useConversation() {
  const api = useApi()
  const [session, setSession] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [frames, setFrames] = useState<Frame[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [disconnected, setDisconnected] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState('')
  const [input, setInput] = useState('')
  const [context, setContext] = useState('')
  const [model, setModel] = useState<ModelSelection>()
  const [requestId, setRequestId] = useState('')
  const lifetime = useRef<AbortController>(null!)
  const last = turns.at(-1)
  const busy = submitting || (!!last && !isTerminalRun(last.status))

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [])

  async function observe(key: string, run: Turn, after: number) {
    const { signal } = lifetime.current
    setDisconnected(false)
    setError('')
    const turn = { ...run }
    try {
      for await (const event of api.runtime(key, signal).events(turn.id, after)) {
        const frame = consume(turn, event, Math.round(performance.now() - turn.started))
        const snapshot = { ...turn }
        setFrames(previous => [...previous, frame])
        setTurns(previous => [...previous.slice(0, -1), snapshot])
        if (isTerminalRun(turn.status)) {
          setStopping(false)
          return
        }
      }
      throw new Error('事件流提前结束')
    } catch (e) {
      if (signal.aborted) return
      setError(errorText(e))
      setDisconnected(true)
    }
  }

  async function send(key: string) {
    if (!input.trim() || busy) return
    const runtime = api.runtime(key, lifetime.current.signal)
    const started = performance.now()
    setSubmitting(true)
    setError('')
    try {
      const parsed = context.trim() ? JSON.parse(context) : undefined
      // 同一次提交失败后重试沿用原 ID，收到 runId 后才清空。
      const id = requestId.trim() || crypto.getRandomValues(new Uint32Array(4)).join('-')
      setRequestId(id)
      let sessionId = session
      if (!sessionId) {
        sessionId = (await runtime.createSession()).sessionId
        setSession(sessionId)
      }
      const { runId } = await runtime.submit(sessionId, { input: input.trim(), context: parsed, requestId: id, model })
      const turn: Turn = { id: runId, input, text: '', tools: [], status: 'queued', started }
      setRequestId('')
      setModel(undefined)
      setInput('')
      setFrames([])
      setTurns(previous => [...previous.filter(t => t.id !== runId), turn])
      void observe(key, turn, 0)
    } catch (e) {
      setError(e instanceof SyntaxError ? '请填写有效的 context JSON。' : errorText(e))
    } finally {
      setSubmitting(false)
    }
  }

  function resume(key: string) {
    if (last) void observe(key, last, frames.at(-1)?.event.seq ?? 0)
  }

  async function cancel(key: string) {
    if (!last || stopping || submitting) return
    setStopping(true)
    try {
      await api.runtime(key, lifetime.current.signal).cancel(last.id)
      if (disconnected) resume(key)
    } catch (e) {
      setStopping(false)
      setError(errorText(e))
    }
  }

  return { session, turns, last, frames, busy, stopping, submitting, disconnected, error, input, setInput,
    context, setContext, model, setModel, requestId, setRequestId, send, cancel, resume }
}
