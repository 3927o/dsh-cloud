import { useMemo } from 'react'
import { ChartGantt } from 'lucide-react'
import { clock, duration, spanFor, type Span, type TraceNode } from './events'

interface Bar extends Omit<Span, 'kind'> {
  id: string
  kind: Span['kind'] | 'block'
}

function barsFor(node: TraceNode): Bar[] {
  const span = spanFor(node)
  if (!span) return []
  const id = node.id
  const rows: Bar[] = [{ ...span, id }]
  if (node.event && node.attempt) {
    for (const { start, end, kind, index } of node.attempt.blocks) {
      rows.push({ id, kind: 'block', label: kind + ' · ' + index, start, end })
    }
  }
  return rows
}

function layout(nodes: TraceNode[]) {
  const bars = nodes.flatMap(barsFor)
  let min = Infinity
  let max = -Infinity
  for (const { start, end, first } of bars) {
    for (const time of [start, end, first]) {
      if (time == null) continue
      min = Math.min(min, time)
      max = Math.max(max, time)
    }
  }
  return { bars, min, max }
}

export function Timeline({ nodes, selected, select }: {
  nodes: TraceNode[]; selected?: string; select: (id: string) => void
}) {
  const { bars, min, max } = useMemo(() => layout(nodes), [nodes])
  if (!bars.length) return null
  const at = (time: number) => ((time - min) / (max - min || 1)) * 100 + '%'
  return <section className="trace-timeline" aria-label="执行时间轴">
    <div className="trace-axis muted tnum">
      <strong className="row"><ChartGantt size={16} />时间轴</strong>
      <div className="spread mono"><span>{clock(min)}</span>{max !== min && <span>{clock(max)}</span>}</div>
      <span className="trace-legend">首个输出</span>
    </div>
    <div className="trace-bars">
      {bars.map(({ id, label, kind, start, end, first }, i) => {
        const left = start ?? end!
        const right = end ?? start!
        const text = start == null || end == null ? '时间点' : duration(start, end)
        const title = [label, clock(left), start != null && end != null && clock(right), first != null && '首个输出 ' + clock(first)].filter(Boolean).join(' · ')
        return <button className="trace-bar" data-kind={kind} key={i} title={title} aria-pressed={selected === id} onClick={() => select(id)}>
          <span className="truncate">{kind !== 'block' && <span className="mono">{id.slice(0, 8)}</span>}{label}</span>
          <span className="trace-track">
            <span className="trace-range" style={{ left: at(Math.min(left, right)), right: `calc(100% - ${at(Math.max(left, right))})` }} />
            {first != null && <span className="trace-first" style={{ left: at(first) }} />}
          </span>
          <span className="tnum">{text}</span>
        </button>
      })}
    </div>
  </section>
}
