import type {} from '@deepseek-ai/dsh-llm-retry/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { SessionTrace, TraceRun } from '@dsh-cloud/contracts'
import { readAttempt, type Attempt } from './model.ts'

export interface EventNode {
  id: string
  event: SessionEvent
  run?: TraceRun
  turn?: number
  step?: number
  attempt?: Attempt
  links: SessionEvent[]
}
export type TraceNode = EventNode | { id: string; run: TraceRun; event?: undefined }

export const statusText = { queued: '排队中', running: '执行中', completed: '已完成', failed: '失败', cancelled: '已取消' }
export const eventId = (event: SessionEvent) => '#' + event.seq

export function isCore(node: TraceNode) {
  if (!node.event) return true
  return /^(assistant\/|llm\/retry|tool\/|compaction\/|plugin:|turn\/start|step\/start)/.test(node.event.type)
}

function link(a: EventNode | undefined, b: EventNode) {
  if (!a) return
  a.links.push(b.event)
  b.links.push(a.event)
}

function assignRuns(runs: TraceRun[], count: number) {
  const owners: (TraceRun | null | undefined)[] = []
  for (const run of runs) {
    if (run.seqStart == null || run.seqEnd == null) continue
    // null 表示区间重叠，即使第三个区间也命中，仍不能确定归属。
    for (let i = run.seqStart; i <= run.seqEnd && i < count; i++) {
      owners[i] = owners[i] === undefined ? run : null
    }
  }
  return owners
}

export function traceNodes({ runs, events }: SessionTrace): TraceNode[] {
  const owners = assignRuns(runs, events.length)
  const nodes: TraceNode[] = []
  const calls = new Map<string, EventNode>()
  const retries = new Map<string, EventNode>()
  let turn: number | undefined
  let step: number | undefined
  let header: Attempt['header']
  let context: Attempt['context']
  let compaction: EventNode | undefined
  let attemptStart: EventNode | undefined
  let settlement: EventNode | undefined
  let newFrom = 0
  let number = 0
  let nextRun = 0

  function appendRun() {
    const run = runs[nextRun++]
    nodes.push({ id: run.id, run })
  }

  for (const event of events) {
    const run = owners[event.seq] ?? undefined
    while (nextRun < runs.length && (runs[nextRun] === run || runs[nextRun].createdAt <= event.time)) appendRun()
    if (event.type === 'turn/start') turn = event.data.turn
    if (event.type === 'step/start') {
      turn = event.data.turn
      step = event.data.step
      newFrom = settlement?.event.seq ?? newFrom
      settlement = undefined
      number = 0
    }
    const node: EventNode = { id: eventId(event), event, turn, step, run, links: [] }
    nodes.push(node)
    // 压缩插件不属于宿主依赖，只识别原生日志中的成对边界。
    const type: string = event.type
    if (type === 'compaction/start') compaction = node
    if (type === 'compaction/end') { link(compaction, node); compaction = undefined }

    switch (event.type) {
      case 'session/end-seed':
        compaction = undefined
        break
      case 'step/start':
        attemptStart = node
        break
      case 'step/end':
        step = undefined
        attemptStart = undefined
        break
      case 'turn/end':
        turn = undefined
        break
      case 'request/header':
        header = event
        break
      case 'request/context':
        context = event
        break
      case 'assistant/attempt':
      case 'assistant/message':
        node.attempt = readAttempt(event, { number: ++number, start: attemptStart?.event.time, header, context, newFrom })
        if (attemptStart?.event.type === 'llm/retry-started') link(attemptStart, node)
        attemptStart = undefined
        settlement = node
        break
      case 'llm/retry':
        if (settlement?.event.type === 'assistant/attempt') link(settlement, node)
        retries.set(event.data.retryId, node)
        break
      case 'llm/retry-started':
        link(retries.get(event.data.retryId), node)
        retries.delete(event.data.retryId)
        attemptStart = node
        break
      case 'tool/call': {
        const { turn, step, callId } = event.data
        calls.set(`${turn}/${step}/${callId}`, node)
        if (settlement?.event.type === 'assistant/message') link(settlement, node)
        break
      }
      case 'tool/result': {
        // 压缩时重写旧结果不代表工具再次提交了结果。
        if (event.surfaceOp !== 'append') break
        const { turn, step, message } = event.data
        const key = `${turn}/${step}/${message.toolCallId}`
        link(calls.get(key), node)
        calls.delete(key)
        break
      }
    }
  }
  while (nextRun < runs.length) appendRun()
  return nodes
}

export interface Span {
  kind: 'queue' | 'model' | 'retry' | 'tool' | 'compression' | 'plugin' | 'unassigned'
  label: string
  start?: number
  end?: number
  first?: number
}

export function spanFor(node: TraceNode): Span | undefined {
  if (!node.event) {
    const { createdAt, startedAt } = node.run
    return { kind: 'queue', label: '排队', start: createdAt, end: startedAt ?? undefined }
  }
  const { event, links, attempt } = node
  const type: string = event.type
  const paired = (type: string) => links.find(other => other.type === type)
  if (attempt) return { kind: 'model', label: `模型 · 尝试 ${attempt.number}`, start: attempt.start, end: event.time, first: attempt.first }
  if (event.type === 'llm/retry') return { kind: 'retry', label: '重试等待', start: event.time, end: paired('llm/retry-started')?.time }
  if (event.type === 'tool/call') {
    const result = paired('tool/result')
    return { kind: 'tool', label: (result ? '结果提交 · ' : '调用 · ') + event.data.name, start: event.time, end: result?.time }
  }
  if (type === 'compaction/start') return { kind: 'compression', label: '上下文压缩', start: event.time, end: paired('compaction/end')?.time }
  if (type.startsWith('plugin:')) return { kind: 'plugin', label: type, start: event.time }
  if (type === 'compaction/end' && !paired('compaction/start')) return { kind: 'compression', label: '压缩结束', end: event.time }
  if (event.type === 'tool/result' && event.surfaceOp === 'append' && !paired('tool/call')) return { kind: 'tool', label: '结果提交', end: event.time }
  if (type === 'llm/retry-started' && !paired('llm/retry')) return { kind: 'retry', label: '开始重试', end: event.time }
  if (!node.run) return { kind: 'unassigned', label: '未归属 · ' + type, start: event.time }
}

export function duration(start?: number | null, end?: number | null) {
  return start == null || end == null ? '—' : (end - start).toLocaleString('zh-CN') + ' ms'
}

const formatter = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hour12: false })
export const clock = (time: number) => formatter.format(time)
