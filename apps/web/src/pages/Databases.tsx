import { useEffect, useState, type MouseEventHandler } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Activity, ArrowLeftRight, CircleAlert, CircleCheck, Database as DatabaseIcon, LoaderCircle, MessagesSquare, Pencil, Plus, Trash2 } from 'lucide-react'
import { usePlatform, platform, useWorkspace, type Database, type Probe, type SessionDatabase, type WorkspaceDatabase } from '../api'
import { Editor, Feedback, IconButton, Meta, PageHeader, date, field, short } from '../ui'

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
    {!inEditor && state === 'idle' && probe.isSuccess && <span className="muted" role="status">上次成功 · {probe.data}</span>}
    {inEditor && <span role="status" className={state === 'success' ? 'sr-only' : 'probe-result'} data-state={probe.status}>
      {probe.error?.message ?? (probe.isSuccess && '连接成功 · ' + probe.data)}
    </span>}
  </>
}

const engines = { postgres: 'PostgreSQL', mysql: 'MySQL' }

export function DatabasePool() {
  const workspace = useWorkspace()
  const path = workspace.path + '/databases'
  const { data, error } = usePlatform<WorkspaceDatabase[]>(path)
  const [action, setAction] = useState<{ edit?: WorkspaceDatabase } | { remove: WorkspaceDatabase }>()
  const cache = useQueryClient()
  const close = () => setAction(undefined)
  return <div className="page-container">
    <PageHeader title="数据库" subtitle={workspace.name + ' 的共享数据库。连接信息更新后，已绑定的 Agent 在下次获取连接时生效。'}>
      {workspace.owner && <button className="btn btn-primary" onClick={() => setAction({})}><Plus />添加数据库</button>}
    </PageHeader>
    <section className="panel">
      <div className="panel-header"><h2 className="panel-title"><DatabaseIcon size={17} />数据库连接<span className="muted">{data?.length}</span></h2></div>
      {error || !data ? <Feedback error={error} /> : !data.length ? <Feedback>暂无数据库。请由空间所有者添加 PostgreSQL 或 MySQL 连接。</Feedback> :
        data.map(db => <ResourceRow key={db.id + db.target} db={db} path={path + '/' + db.id}
          edit={() => setAction({ edit: db })} remove={() => setAction({ remove: db })} />)}
    </section>
    {action && ('remove' in action ? <Editor destructive title={'删除数据库连接 ' + action.remove.name} submit="删除" onClose={close} save={async () => {
      await platform(path + '/' + action.remove.id, 'DELETE')
      await cache.invalidateQueries()
    }}>删除连接不会清空数据库。已有 Agent 使用时需先解除绑定。</Editor> :
      <ResourceEditor path={path} current={action.edit} close={close} />)}
  </div>
}

function ResourceRow({ db, path, edit, remove }: { db: WorkspaceDatabase; path: string; edit: () => void; remove: () => void }) {
  const { owner } = useWorkspace()
  const probe = useProbe()
  return <>
    <div className="slot-row-head">
      <div className="kv-main">
        <div className="row"><strong>{db.name}</strong>
          <span className="pill pill-accent">{db.readonly ? '只读' : '读写'}</span>
          <span className="muted mono" title={db.id}>{short(db.id)}</span>
        </div>
        <div className="kv-meta"><span>{engines[db.type]}</span><span className="mono">{db.target}</span>连接池 {db.poolSize}</div>
      </div>
      {owner && <div className="icon-actions">
        <ProbeButton probe={probe} onClick={() => probe.mutate({ path })} />
        <IconButton className="is-bordered" label={'编辑连接 ' + db.name} onClick={edit}><Pencil /></IconButton>
        <IconButton className="is-bordered is-danger" label={'删除连接 ' + db.name} onClick={remove}><Trash2 /></IconButton>
      </div>}
    </div>
    {probe.error && <div className="probe-error error" role="alert">{probe.error.message}</div>}
  </>
}

function ResourceEditor({ path, current, close }: { path: string; current?: WorkspaceDatabase; close: () => void }) {
  const cache = useQueryClient()
  const probe = useProbe()
  const [type, setType] = useState(current?.type ?? 'postgres')
  const keep = current?.type === type
  const url = current ? path + '/' + current.id : path
  function input(form: FormData) {
    const name = field(form, 'name')
    const target = field(form, 'target')
    const poolSize = Number(form.get('pool'))
    const readonly = form.has('readonly')
    // 只提交本次编辑的字段，避免改名时覆盖其他所有者刚调整的只读限制。
    return {
      ...(name !== current?.name && { name }),
      ...(!keep && { type }),
      ...(target && { url: target }),
      ...(poolSize !== current?.poolSize && { poolSize }),
      ...(readonly !== current?.readonly && { readonly }),
    }
  }
  return <Editor title={current ? '编辑数据库连接' : '添加数据库'} onClose={close} save={async form => {
    const changes = input(form)
    if (!Object.keys(changes).length) return
    await platform(url, current ? 'PATCH' : 'POST', changes)
    await cache.invalidateQueries()
  }}>
    <label className="field">数据库名称<input className="input" name="name" required maxLength={128} defaultValue={current?.name} placeholder="例如 订单库" /></label>
    <label className="field">数据库引擎
      <select className="select" value={type} onChange={e => { setType(e.target.value as Database['type']); probe.reset() }}>
        <option value="postgres">PostgreSQL</option><option value="mysql">MySQL</option>
      </select>
    </label>
    <label className="field">连接 URL{keep && '（留空保留原连接）'}
      <input key={type} className="input mono" type="password" name="target" autoComplete="off" onChange={() => probe.reset()}
        required={!keep} placeholder={keep ? current.target : type + '://user:password@host/dbname'} />
    </label>
    <label className="field">默认连接池上限<input className="input" type="number" name="pool" min={1}
      defaultValue={current?.poolSize ?? 10} required onChange={() => probe.reset()} /></label>
    <label><input name="readonly" type="checkbox" defaultChecked={current?.readonly} onChange={() => probe.reset()} /> 限制为只读（不能用作会话库）</label>
    <span className="field-hint">绑定后，Agent 的插件可读取连接凭据。需要强制只读时，请使用只读数据库账号。请勿使用平台库凭据。</span>
    <div className="row editor-probe">
      <ProbeButton inEditor probe={probe} onClick={e => {
        const form = e.currentTarget.form!
        if (form.reportValidity()) probe.mutate({ path: url, body: input(new FormData(form)) })
      }} />
      <span className="field-hint">仅执行 SELECT 1，不会建表。</span>
    </div>
    {current && <div className="inline-note session-warning">修改将影响所有绑定的 Agent。更换会话库目标前需排空相关任务，历史数据留在原库。</div>}
  </Editor>
}

export function SessionDatabasePanel({ path }: { path: string }) {
  const { canEdit } = useWorkspace()
  const { data, error } = usePlatform<SessionDatabase>(path)
  const db = data?.configured ? data : undefined
  const [action, setAction] = useState<'edit' | 'remove'>()
  const cache = useQueryClient()
  const close = () => setAction(undefined)
  return <section className="panel">
    <div className="panel-header">
      <h2 className="panel-title"><MessagesSquare size={17} />会话存储</h2>
      {canEdit && <div className="icon-actions">
        <button className="btn btn-sm btn-secondary" disabled={!data} onClick={() => setAction('edit')}>
          {db ? <><ArrowLeftRight />更换会话库</> : <><Plus />绑定会话库</>}
        </button>
        {db && <IconButton className="is-bordered is-danger" label="解绑会话库" onClick={() => setAction('remove')}><Trash2 /></IconButton>}
      </div>}
    </div>
    {error || !data ? <Feedback error={error} /> : !db ?
      <div className="inline-note">激活版本前，请绑定一个可写的空间数据库。</div> :
      <div className="kv-row"><div className="kv-main"><strong>{db.name}</strong>
        <div className="kv-meta"><span>{engines[db.type]}</span><span className="mono">{db.target}</span>连接池 {db.poolSize}</div>
      </div></div>}
    {action === 'edit' && <BindingEditor usage="session" path={path} current={db} close={close} />}
    {action === 'remove' && <Editor title="解绑会话库" destructive submit="解绑" onClose={close} save={async () => {
      await platform(path, 'DELETE')
      await cache.invalidateQueries()
    }}>解绑后，无法激活版本、提交新任务或读取历史。原库的数据会保留。</Editor>}
  </section>
}

export function DatabaseRow({ db, edit, remove }: { db: Database; edit: () => void; remove: () => void }) {
  const { canEdit } = useWorkspace()
  return <div className="kv-row">
    <div className="kv-main">
      <div className="row"><strong className="mono">{db.slot}</strong><span>{db.name}</span>
        <span className="pill pill-accent">{db.readonly ? '只读' : '读写'}</span></div>
      <div className="kv-meta"><span>{engines[db.type]}</span><span className="mono">{db.target}</span>
        <span>连接池 {db.poolSize}{db.poolSizeOverride == null ? '（继承）' : '（覆盖）'}</span><span>{date(db.updatedAt)}</span></div>
    </div>
    {canEdit && <div className="icon-actions">
      <IconButton label={'编辑绑定 ' + db.slot} className="is-bordered" onClick={edit}><Pencil /></IconButton>
      <IconButton label={'解绑 ' + db.slot} className="is-bordered is-danger" onClick={remove}><Trash2 /></IconButton>
    </div>}
  </div>
}

type BindingEditorProps = { path: string; close: () => void } & (
  | { usage: 'session'; current?: Extract<SessionDatabase, { configured: true }> }
  | { usage: 'business'; current?: Database; slots: Database[] }
)

export function BindingEditor(props: BindingEditorProps) {
  const { path, current, close } = props
  const business = props.usage === 'business'
  const workspace = useWorkspace()
  const { data, error } = usePlatform<WorkspaceDatabase[]>(workspace.path + '/databases')
  const cache = useQueryClient()
  const [id, select] = useState(current?.databaseId ?? '')
  const choices = business ? data : data?.filter(db => !db.readonly)
  const target = choices?.find(db => db.id === id)
  const title = business ? current ? '编辑业务库绑定' : '绑定业务库' : current ? '更换会话库' : '绑定会话库'
  return <Editor title={title} onClose={close} save={async form => {
    if (!target) throw new Error('请选择可用的空间数据库。')
    if (business) {
      const slot = field(form, 'slot')
      if (!current && props.slots.some(db => db.slot === slot)) throw new Error('槽位已绑定，请编辑已有绑定。')
      await platform(path + '/' + slot, 'PUT', { databaseId: id, readonly: form.has('readonly'),
        poolSize: field(form, 'pool') ? Number(form.get('pool')) : undefined })
    } else await platform(path, 'PUT', { databaseId: id })
    await cache.invalidateQueries()
  }}>
    {business && <label className="field">业务库槽位<input className="input mono" name="slot" required pattern={'[a-z][a-z0-9_\\-]{0,63}'}
      defaultValue={props.current?.slot} readOnly={!!current} placeholder="例如 orders" />
      <span className="field-hint">与 Profile 中 ctx.databases.get(名称) 使用的名称一致。</span></label>}
    {error || !choices ? <Feedback error={error} /> : choices.length ? <>
      <label className="field">空间数据库<select className="select" required value={id} onChange={e => select(e.target.value)}>
        <option value="">请选择数据库</option>
        {choices.map(db => <option key={db.id} value={db.id}>{db.name} · {engines[db.type]} · {short(db.id)}{db.readonly && ' · 只读'}</option>)}
      </select></label>
      {target && <Meta label="连接目标">{target.target}</Meta>}
      {business ? <>
        <label className="field">连接池上限（可选）<input type="number" min={1} name="pool" className="input" defaultValue={props.current?.poolSizeOverride ?? ''}
          placeholder={'继承空间设置' + (target ? ' · ' + target.poolSize : '')} /></label>
        <label><input type="checkbox" name="readonly" defaultChecked={props.current?.readonlyOverride} /> 此槽位始终只读</label>
        {target?.readonly && <span className="field-hint">空间数据库当前为只读，取消勾选仍不可写。</span>}
      </> : <div className="inline-note session-warning">
        绑定前需排空任务。首次使用将初始化会话表，遇到同名冲突会停止。切换后历史留在原库，Playground 将开启新会话。
      </div>}
    </> : <Feedback>没有可用的{!business && '可写'}数据库，请由空间所有者在「数据库」中添加。</Feedback>}
  </Editor>
}
