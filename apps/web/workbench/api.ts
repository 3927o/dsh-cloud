import { useEffect, useState } from 'react'
import { QueryClient, useQuery } from '@tanstack/react-query'
import type { LocalTrace, WorkbenchEvent, WorkbenchInput, WorkbenchReply } from '@dsh-cloud/contracts/workbench'
import { consume, type Turn } from '../src/conversation'

export const cache = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })

async function request<T>(path: string, options: RequestInit): Promise<T> {
  const response = await fetch('/api/' + path, options)
  const value = await response.json()
  if (!response.ok) throw new Error(value.error)
  return value
}

export function api<K extends keyof WorkbenchInput>(path: K, body: WorkbenchInput[K]) {
  return request<WorkbenchReply[K]>(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
}

export function useLocal<T>(path: string) {
  return useQuery({ queryKey: [path], queryFn: ({ signal }) => request<T>(path, { signal }) })
}

export function useEvents(sessionId: string) {
  const [disconnected, setDisconnected] = useState(false)
  const [stream, setStream] = useState<{ runId: string; text: string }>()
  useEffect(() => {
    const events = new EventSource('/api/events?sessionId=' + sessionId)
    const queryKey = ['session/' + sessionId]
    let text = ''
    let paint = 0
    events.onerror = () => setDisconnected(true)
    events.onmessage = message => {
      const update: WorkbenchEvent = JSON.parse(message.data)
      if (update.type === 'state') {
        setDisconnected(false)
        void cache.invalidateQueries({ queryKey: ['state'] })
        if (update.sessionId === sessionId) void cache.invalidateQueries({ queryKey })
        return
      }
      const { runId } = update
      if (update.type === 'stream') {
        text = update.reset ? update.delta : text + update.delta
        cancelAnimationFrame(paint)
        paint = requestAnimationFrame(() => setStream({ runId, text }))
        return
      }
      const { event } = update
      const trace = cache.getQueryData<LocalTrace>(queryKey)
      const run = trace?.runs.at(-1)
      if (!trace || !run || run.id !== runId || event.seq > trace.events.length) {
        void cache.invalidateQueries({ queryKey }, { cancelRefetch: false })
        return
      }
      if (event.seq === trace.events.length) cache.setQueryData<LocalTrace>(queryKey, {
        ...trace, events: [...trace.events, event],
        runs: [...trace.runs.slice(0, -1), { ...run, seqStart: run.seqStart ?? event.seq, seqEnd: event.seq }],
      })
    }
    return () => { events.close(); cancelAnimationFrame(paint) }
  }, [sessionId])
  return { disconnected, stream }
}

export function conversation(trace: LocalTrace): Turn[] {
  return trace.runs.map(run => {
    const turn: Turn = {
      id: run.id, input: run.input, text: '', tools: [], status: run.status, started: run.createdAt,
      error: run.error ?? undefined, duration: run.finishedAt ? run.finishedAt - run.createdAt : undefined,
    }
    if (run.seqStart != null && run.seqEnd != null) {
      for (const event of trace.events.slice(run.seqStart, run.seqEnd + 1)) {
        consume(turn, { seq: event.seq, type: 'session.event', data: event }, event.time - turn.started)
      }
    }
    return turn
  })
}
