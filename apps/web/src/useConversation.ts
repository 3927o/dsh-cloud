import { useEffect, useRef, useState } from 'react'
import { isTerminalRun, type ModelSelection } from '@dsh-cloud/contracts'
import { playground } from './api'
import { errorText } from './ui'
import { consume, type Turn, type Frame } from './conversation'

export function useConversation(agentId: string) {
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

  async function observe(run: Turn, after: number) {
    const { signal } = lifetime.current
    setDisconnected(false)
    setError('')
    const turn = { ...run }
    try {
      for await (const event of playground(agentId, signal).events(turn.id, after)) {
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

  async function send() {
    if (!input.trim() || busy) return
    const runtime = playground(agentId, lifetime.current.signal)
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
      void observe(turn, 0)
    } catch (e) {
      setError(e instanceof SyntaxError ? '请填写有效的 context JSON。' : errorText(e))
    } finally {
      setSubmitting(false)
    }
  }

  function resume() {
    if (last) void observe(last, frames.at(-1)?.event.seq ?? 0)
  }

  async function cancel() {
    if (!last || stopping || submitting) return
    setStopping(true)
    try {
      await playground(agentId, lifetime.current.signal).cancel(last.id)
      if (disconnected) resume()
    } catch (e) {
      setStopping(false)
      setError(errorText(e))
    }
  }

  return { session, turns, last, frames, busy, stopping, submitting, disconnected, error, input, setInput,
    context, setContext, model, setModel, requestId, setRequestId, send, cancel, resume }
}
