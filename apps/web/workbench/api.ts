import { useEffect, useState } from 'react'
import { QueryClient, useQuery } from '@tanstack/react-query'
import type { LocalTrace } from '../../cli/src/local/protocol'
import { consume, type Turn } from '../src/conversation'

export const cache = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })

export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/' + path, {
    signal, ...body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    },
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value.error)
  return value
}

export function useLocal<T>(path: string) {
  return useQuery({ queryKey: [path], queryFn: ({ signal }) => api<T>(path, undefined, signal) })
}

export function useEvents() {
  const [disconnected, setDisconnected] = useState(false)
  useEffect(() => {
    const events = new EventSource('/api/events')
    events.onerror = () => setDisconnected(true)
    events.addEventListener('state', () => {
      setDisconnected(false)
      void cache.invalidateQueries({ queryKey: ['state'] })
      void cache.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith('session/') })
    })
    events.addEventListener('stream', message => {
      const { sessionId, runId, text } = JSON.parse(message.data)
      cache.setQueryData<LocalTrace>(['session/' + sessionId], current =>
        current && current.runs.at(-1)?.id === runId ? { ...current, streaming: text } : current)
    })
    events.addEventListener('event', message => {
      const { sessionId, runId, event } = JSON.parse(message.data)
      const queryKey = ['session/' + sessionId]
      const trace = cache.getQueryData<LocalTrace>(queryKey)
      const run = trace?.runs.at(-1)
      if (!trace || !run || run.id !== runId || event.seq > trace.events.length) {
        void cache.invalidateQueries({ queryKey })
        return
      }
      if (event.seq === trace.events.length) cache.setQueryData<LocalTrace>(queryKey, {
        ...trace, events: [...trace.events, event],
        runs: [...trace.runs.slice(0, -1), { ...run, seqStart: run.seqStart ?? event.seq, seqEnd: event.seq }],
      })
    })
    return () => events.close()
  }, [])
  return disconnected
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
    if (run.status === 'running' && trace.streaming != null) turn.text = trace.streaming
    return turn
  })
}
