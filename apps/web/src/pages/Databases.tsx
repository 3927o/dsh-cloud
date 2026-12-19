import { useEffect, useState, type MouseEventHandler } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Activity, ArrowLeftRight, CircleAlert, CircleCheck, LoaderCircle, MessagesSquare, Pencil, Plus, Trash2 } from 'lucide-react'
import { usePlatform, platform, useWorkspace, type Database, type Probe, type SessionDatabase } from '../api'
import { Editor, Feedback, IconButton, Meta, date, field } from '../ui'

function useProbe() {
  return useMutation({
    mutationFn: async ({ path, body }: { path: string; body?: unknown }) => {
      const result = await platform<Probe>(path + '/test', 'POST', body)
      if (!result.ok) throw new Error(result.error || '连接失败，请检查地址和凭据。')
      return result.latencyMs + ' ms'
    },
  })
}

const probeStates = {
  idle: { Icon: Activity, label: '测试连接' },
  pending: { Icon: LoaderCircle, label: '正在测试' },
  success: { Icon: CircleCheck, label: '连接成功' },
  error: { Icon: CircleAlert, label: '重新测试' },
}

function ProbeButton({ probe, onClick, inEditor = false }: {
  probe: ReturnType<typeof useProbe>
  onClick: MouseEventHandler<HTMLButtonElement>
  inEditor?: boolean
}) {
  const [dismissedAt, setDismissedAt] = useState(0)
  useEffect(() => {
    if (!probe.isSuccess) return
    // 快速返回的结果也保留 3 秒。再次测试时，旧计时器不能清除新结果。
    const timer = window.setTimeout(() => setDismissedAt(probe.submittedAt), 3000)
    return () => window.clearTimeout(timer)
  }, [probe.isSuccess, probe.submittedAt])

  const state = probe.isSuccess && probe.submittedAt === dismissedAt ? 'idle' : probe.status
  const { Icon, label } = probeStates[state]
  return <>
    <button type="button" className="btn btn-sm probe-btn" data-state={state}
      disabled={probe.isPending} aria-busy={probe.isPending} onClick={onClick}
      title={probe.isSuccess ? '再次测试连接' : label}>
      <Icon key={probe.submittedAt} className={probe.isPending ? 'spin' : undefined} />
      {label}{state === 'success' && <span className="tnum">{probe.data}</span>}
    </button>
    {inEditor && <span role="status" className={state === 'success' ? 'sr-only' : 'probe-result'} data-state={probe.status}>
      {probe.error?.message ?? (probe.isSuccess && '连接成功 · ' + probe.data)}
    </span>}
  </>
}

const engines = { postgres: 'PostgreSQL', mysql: 'MySQL' }

function ConnectionStats({ db, probe }: { db: Database | SessionDatabase; probe: ReturnType<typeof useProbe> }) {
  return <>
    {probe.error && <div className="probe-error error" role="alert">{probe.error.message}</div>}
    <div className="slot-spec-grid">
      {'slot' in db ? <Meta label="引擎">{engines[db.type]}</Meta> : <Meta label="访问权限">读写</Meta>}
      <Meta label="连接池">{db.poolSize}</Meta>
      <Meta label="连接测试"><span role="status" className="probe-result" data-state={probe.status}>
        {probe.isPending ? '正在测试…' : probe.error ? '连接失败' : probe.isSuccess ? '连接成功 · ' + probe.data : '未测试'}
      </span></Meta>
      <Meta label="最近更新">{date(db.updatedAt)}</Meta>
    </div>
  </>
}

export function SessionDatabasePanel({ path, onChange }: { path: string; onChange: () => void }) {
  const cache = useQueryClient()
  const { data, error, isPending } = usePlatform<SessionDatabase | { configured: false }>(path)
  const db = data?.configured ? data : undefined
  const [editing, setEditing] = useState(false)
  const { canEdit } = useWorkspace()
  const [changed, setChanged] = useState(false)
  const probe = useProbe()
  return <section className="panel">
    <div className="panel-header">
      <h2 className="panel-title"><MessagesSquare size={17} />会话存储</h2>
      {canEdit && <button className="btn btn-sm btn-secondary" disabled={!data} onClick={() => setEditing(true)}>
        {db ? <><ArrowLeftRight />更换会话库</> : <><Plus />配置会话库</>}
      </button>}
    </div>
    {error || isPending ? <Feedback error={error} /> : !db ?
      <div className="inline-note">未配置会话库。激活版本前，请先添加可读写的 PostgreSQL 或 MySQL 数据库。</div> : <>
      <div className="slot-row-head">
        <div className="kv-main">
          <div className="row"><strong>会话库</strong>
            <span className="pill pill-accent">{engines[db.type]}</span>
            {changed && <span className="pill pill-success" role="status">已保存</span>}
          </div>
          <span className="muted mono">{db.target}</span>
        </div>
        {canEdit && <div className="icon-actions"><ProbeButton probe={probe} onClick={() => probe.mutate({ path })} /></div>}
      </div>
      <ConnectionStats db={db} probe={probe} />
    </>}
    {editing && <SessionDatabaseEditor path={path} current={db} close={() => setEditing(false)} saved={async () => {
      probe.reset()
      onChange()
      await cache.invalidateQueries()
      setChanged(true)
    }} />}
  </section>
}

function SessionDatabaseEditor({ path, current, close, saved }: {
  path: string; current?: SessionDatabase; close: () => void; saved: () => Promise<void>
}) {
  const probe = useProbe()
  const [type, setType] = useState(current?.type ?? 'postgres')
  const [url, setUrl] = useState('')
  const preview = URL.parse(url)
  function body(form: FormData) {
    return { config: { type, url: url.trim(), poolSize: Number(form.get('pool')) } }
  }
  return <Editor title={current ? '更换会话库' : '配置会话库'} submit={current ? '确认切换' : '保存配置'} onClose={close} save={async form => {
    await platform(path, 'PUT', body(form))
    await saved()
  }}>
    {current && <Meta label="当前会话库">{engines[current.type]} · {current.target}</Meta>}
    <label className="field">目标数据库
      <select className="select" value={type} onChange={e => { setType(e.target.value as Database['type']); setUrl(''); probe.reset() }}>
        <option value="postgres">PostgreSQL</option><option value="mysql">MySQL</option>
      </select>
    </label>
    <label className="field">连接 URL
      <input className="input mono" type="password" name="target" autoComplete="off" required value={url}
        placeholder={type + '://user:password@host/dbname'} onChange={e => { setUrl(e.target.value); probe.reset() }} />
      {preview?.host && <span className="field-hint mono">{preview.host}{preview.pathname}</span>}
      <span className="field-hint">本 Agent 的插件可以读取连接凭据。请使用独立的会话库和账号，勿填写平台库凭据。</span>
    </label>
    <label className="field">连接池上限<input className="input" type="number" name="pool" min={1}
      defaultValue={current?.poolSize ?? 10} required onChange={() => probe.reset()} /></label>

    <div className="row editor-probe">
      <ProbeButton inEditor probe={probe} onClick={e => {
        const form = e.currentTarget.form!
        if (form.reportValidity()) probe.mutate({ path, body: body(new FormData(form)) })
      }} />
      <span className="field-hint">首次保存会自动建表。如有同名表，平台会停止初始化。</span>
    </div>
    {current && <div className="inline-note session-warning">
      切换后立即生效，历史消息留在原库，不会迁移。继续使用原会话 ID 时只读取目标库中的历史。Playground 将开启新会话。
    </div>}
  </Editor>
}

export function DatabaseRow({ db, path, edit, remove }: { db: Database; path: string; edit: () => void; remove: () => void }) {
  const { canEdit } = useWorkspace()
  const probe = useProbe()
  return <>
    <div className="slot-row-head">
      <div className="kv-main">
        <div className="row"><strong className="mono">{db.slot}</strong>
          <span className="pill pill-accent">{db.readonly ? '只读' : '读写'}</span>
        </div>
        <span className="muted mono">{db.target}</span>
      </div>
      {canEdit && <div className="icon-actions">
        <ProbeButton probe={probe} onClick={() => probe.mutate({ path })} />
        <IconButton className="is-bordered" label="编辑连接" onClick={edit}><Pencil /></IconButton>
        <IconButton className="is-bordered is-danger" label="删除业务库" onClick={remove}><Trash2 /></IconButton>
      </div>}
    </div>
    <ConnectionStats db={db} probe={probe} />
  </>
}

export function DatabaseEditor({ root, current, close }: { root: string; current?: Database; close: () => void }) {
  const cache = useQueryClient()
  const probe = useProbe()
  const [type, setType] = useState(current?.type ?? 'postgres')
  const keep = current?.type === type

  function binding(form: FormData) {
    const slot = field(form, 'slot')
    const path = root + '/databases/' + slot
    const target = field(form, 'target')
    const readonly = form.has('readonly')
    const poolSize = Number(form.get('pool'))
    if (!target) return { path, method: 'PATCH', body: { readonly, poolSize } }
    const config = { type, url: target, poolSize }
    return { path, method: 'PUT', body: { config, readonly } }
  }

  return <Editor title={current ? '编辑连接' : '添加数据库'} onClose={close} save={async form => {
    const { path, method, body } = binding(form)
    await platform(path, method, body)
    await cache.invalidateQueries()
  }}>
    <label className="field">数据库名称<input className="input mono" name="slot" required pattern={'[a-z][a-z0-9_\\-]{0,63}'}
      defaultValue={current?.slot} readOnly={!!current} onChange={() => probe.reset()} placeholder="例如 kb" />
      {!current && <span className="field-hint">插件按此名称访问。以小写字母开头，可含小写字母、数字、下划线和连字符，最多 64 个字符。</span>}</label>
    <label className="field">数据库引擎
      <select className="select" value={type} onChange={e => { setType(e.target.value as Database['type']); probe.reset() }}>
        <option value="postgres">PostgreSQL</option><option value="mysql">MySQL</option>
      </select>
    </label>
    <label className="field">连接 URL{keep && '（留空保留原连接）'}
      <input key={type} className="input mono" type="password" name="target" autoComplete="off"
        onChange={() => probe.reset()} required={!keep} placeholder={keep ? current.target : undefined} />
    </label>
    <label className="field">连接池上限<input className="input" type="number" name="pool" min={1}
      defaultValue={current?.poolSize ?? 10} required onChange={() => probe.reset()} /></label>
    <label><input name="readonly" type="checkbox" defaultChecked={current?.readonly} onChange={() => probe.reset()} />数据库服务只读</label>
    <span className="field-hint">插件可以读取连接凭据。需要强制只读时，请使用只读数据库账号。</span>
    <div className="row editor-probe">
      <ProbeButton inEditor probe={probe} onClick={e => {
        const form = e.currentTarget.form!
        if (!form.reportValidity()) return
        const { path, method, body } = binding(new FormData(form))
        probe.mutate({ path, body: method === 'PUT' ? body : undefined })
      }} />
    </div>
  </Editor>
}
