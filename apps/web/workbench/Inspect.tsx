import { memo, useMemo, useState, type SubmitEvent } from 'react'
import { ChartGantt, Play, Wrench } from 'lucide-react'
import type { LocalState, LocalTrace, ToolReply } from '@dsh-cloud/contracts/workbench'
import { errorText } from '../src/ui'
import { Explorer } from '../src/pages/traces/Explorer'
import { traceNodes } from '../src/pages/traces/events'
import { ModelRequest } from '../src/pages/traces/ModelCall'
import { Json } from '../src/pages/traces/Payload'
import '../src/pages/traces/traces.css'
import { api } from './api'

export const Trace = memo(function Trace({ trace, run }: { trace: LocalTrace; run?: string }) {
  return <div className="trace-detail">
    {trace.runs.length ? <Explorer key={run} trace={trace} initialRunId={run} /> :
      <div className="chat-empty"><ChartGantt size={32} /><strong>等待第一轮对话</strong>
        <span>发送消息后，在这里查看模型请求、工具调用和耗时。</span></div>}
  </div>
})

export const Prompts = memo(function Prompts({ trace, run }: { trace: LocalTrace; run?: string }) {
  const [choice, setChoice] = useState('')
  const attempts = useMemo(() => traceNodes(trace).flatMap(n => n.event && n.attempt ?
    [{ id: n.id, seq: n.event.seq, attempt: n.attempt, run: n.run?.id }] : []), [trace])
  const current = attempts.find(n => n.id === choice) ?? attempts.findLast(n => n.run === run) ?? attempts.at(-1)
  if (!current) return <div className="chat-empty">模型请求结束后，可在这里查看当时的提示词、消息和工具定义。</div>
  return <div className="local-scroll trace-stack">
    <label className="field">历史模型请求<select className="select" value={current.id} onChange={e => setChoice(e.target.value)}>
      {attempts.map(n => <option key={n.id} value={n.id}>{n.id} · {n.attempt.header?.data.header.config.model} · 尝试 {n.attempt.number}</option>)}
    </select></label>
    <ModelRequest key={current.id} attempt={current.attempt} events={trace.events} before={current.seq} />
  </div>
})

type Property = { description?: string; type?: string; enum?: unknown[] }
type Tool = LocalState['tools'][number]

function ToolForm({ tool, ready }: { tool: Tool; ready: boolean }) {
  const schema = tool.parameters as { properties?: Record<string, Property>; required?: string[] }
  const properties = Object.entries(schema.properties ?? {})
  const [raw, setRaw] = useState(!schema.properties)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [output, setOutput] = useState<{ args: object; reply: ToolReply }>()
  async function execute(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    setError('')
    setOutput(undefined)
    setBusy(true)
    try {
      const args = raw ? JSON.parse(String(data.get('args'))) : Object.fromEntries(properties.flatMap(([key, field]) => {
        const value = String(data.get(key))
        if (!value && !schema.required?.includes(key)) return []
        return [[key, field.type === 'string' && !field.enum ? value : JSON.parse(value)]]
      }))
      const reply = await api('tool', { name: tool.name, args })
      setOutput({ args, reply })
    } catch (e) { setError(e instanceof SyntaxError ? '请输入合法的 JSON 参数。' : errorText(e)) }
    finally { setBusy(false) }
  }
  return <form className="trace-stack" onSubmit={execute}>
    <div>{tool.description}</div>
    <details className="trace-fold"><summary>参数定义</summary><Json title="JSON Schema" value={tool.parameters} /></details>
    {schema.properties && <label><input type="checkbox" checked={raw} onChange={e => setRaw(e.target.checked)} /> 使用 JSON 输入</label>}
    {raw ? <textarea className="textarea mono" name="args" aria-label="参数 JSON" required defaultValue="{}" /> :
      properties.map(([key, field]) => {
        const required = schema.required?.includes(key)
        const options = field.enum ?? (field.type === 'boolean' ? [true, false] : null)
        return <label className="field" key={key}>{key}{required ? ' *' : ''} · {field.type ?? 'JSON'}
          {options ? <select className="select" name={key} required={required}><option value="">请选择</option>
            {options.map((v, i) => <option key={i} value={JSON.stringify(v)}>{String(v)}</option>)}</select> :
            field.type === 'integer' || field.type === 'number' ?
              <input className="input" type="number" step={field.type === 'integer' ? 1 : 'any'} name={key} required={required} /> :
              <textarea className="textarea" rows={3} name={key} required={required} placeholder={field.type === 'string' ? '' : 'JSON'} />}
          <span className="field-hint">{field.description}</span>
        </label>
      })}
    <div className="spread"><span className="muted">直接调用工具，无对话 Agent 或本轮 context。写入会实际生效。</span>
      <button className="btn btn-primary" disabled={!ready || busy}><Play />{busy ? '执行中' : '执行'}</button></div>
    {error && <div role="alert" className="error">{error}</div>}
    {output && <>
      <Json title="执行参数" value={output.args} />
      <Json title={(output.reply.error || (output.reply.result as { isError?: boolean })?.isError ? '工具报错' : '执行结果') +
        ' · ' + output.reply.duration + ' ms'} value={output.reply.error ?? output.reply.result} literal={!!output.reply.error} />
    </>}
  </form>
}

export function Tools({ state }: { state: LocalState }) {
  const [name, select] = useState('')
  const tool = state.tools.find(t => t.name === name) ?? state.tools[0]
  if (!tool) return <div className="chat-empty"><Wrench />当前没有可用工具</div>
  return <div className="local-scroll trace-stack">
    <label className="field">已注册工具<select className="select mono" value={tool.name} onChange={e => select(e.target.value)}>
      {state.tools.map(t => <option key={t.name}>{t.name}</option>)}
    </select></label>
    <ToolForm key={tool.name} tool={tool} ready={state.status === 'ready'} />
  </div>
}

export function Plugins({ state }: { state: LocalState }) {
  return <div className="local-scroll trace-stack">
    {state.error && <Json title="Runtime 加载失败" value={state.error} literal />}
    <Json title="运行日志" value={state.logs.join('\n') || '暂无日志'} literal />
    <strong>插件 · {state.plugins.length}</strong>
    {state.plugins.map((plugin, i) => <div key={i} className="spread plugin">
      <div className="kv-main">
        <strong className="mono">{plugin.name}</strong>
        <div className="kv-meta">{plugin.id}{plugin.dependencies.length ? ' · 依赖 ' + plugin.dependencies.join('、') : ''}</div>
      </div>
      <span className={'pill ' + (plugin.disabled ? 'pill-neutral' : 'pill-success')}>{plugin.disabled ? '已禁用' : '已加载'}</span>
    </div>)}
  </div>
}
