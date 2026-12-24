import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Boxes, Database, KeyRound, Pencil, Plus, Trash2, X } from 'lucide-react'
import type { ModelProvider } from '@dsh-cloud/contracts'
import type { LocalState, SettingsChange } from '@dsh-cloud/contracts/workbench'
import { Editor, errorText, field, IconButton } from '../src/ui'
import { ModelSelect, ProviderEditor } from '../src/pages/ModelFields'
import { api, cache, useLocal } from './api'

type Resources = LocalState['settings']
type Connection = Resources['databases'][number]
type Action = { kind: 'provider'; current?: ModelProvider } | { kind: 'database'; current?: Connection } |
  { kind: 'secret'; ref?: string } | { kind: 'remove'; name: string; body: SettingsChange } | { kind: 'default' }

async function save(body: SettingsChange) {
  await api('settings', body)
  await cache.invalidateQueries({ queryKey: ['state'] })
}

function DatabaseEditor({ current, close }: { current?: Connection; close: () => void }) {
  const [result, setResult] = useState('')
  const [testing, setTesting] = useState(false)
  const fields = (data: FormData) => ({
    slot: field(data, 'slot'), value: {
      type: field(data, 'type') as 'postgres' | 'mysql', url: field(data, 'url') || undefined,
      poolSize: Number(field(data, 'pool')), readonly: data.has('readonly'),
    },
  })
  async function test(form: HTMLFormElement) {
    if (!form.reportValidity()) return
    setTesting(true)
    setResult('')
    try {
      const probe = await api('settings', {
        kind: 'probe', ...fields(new FormData(form)),
      })
      setResult(probe.ok ? '连接成功 · ' + probe.latencyMs + ' ms' : probe.error!)
    } catch (e) { setResult(errorText(e)) }
    finally { setTesting(false) }
  }
  return <Editor title={current ? '编辑数据库' : '添加数据库'} onClose={close}
    save={form => save({ kind: 'database', action: current ? 'edit' : 'add', ...fields(form) })}>
    <label className="field">插件使用的名称<input className="input mono" name="slot" defaultValue={current?.slot}
      pattern="[a-z][a-z0-9_\-]{0,63}" readOnly={!!current} required placeholder="kb" /></label>
    <div className="model-pair">
      <label className="field">类型<select name="type" className="select" defaultValue={current?.type}>
        <option value="postgres">PostgreSQL</option><option value="mysql">MySQL</option></select></label>
      <label className="field">连接池大小<input className="input" name="pool" type="number" required min={1} defaultValue={current?.poolSize ?? 10} /></label>
    </div>
    <label className="field">连接串<input className="input" name="url" required={!current} type="password" autoComplete="new-password"
      placeholder={current ? '留空保留 ' + current.target : '包含用户名、密码、主机和数据库名的 URL'} /></label>
    <div className="spread"><label><input name="readonly" type="checkbox" defaultChecked={current?.readonly} />只读</label>
      <button className="btn btn-secondary btn-sm" disabled={testing} type="button" onClick={e => test(e.currentTarget.form!)}>
        {testing ? '测试中…' : '测试连接'}</button></div>
    {result && <span role="status">{result}</span>}
  </Editor>
}

export function Settings({ data, close }: { data: Resources; close: () => void }) {
  const catalog = useLocal<ModelProvider[]>('catalog')
  const [action, edit] = useState<Action>()
  const [model, select] = useState(data.defaultModel)
  const done = () => edit(undefined)
  const add = (label: string, action: Action) => <button className="btn btn-sm btn-secondary" onClick={() => edit(action)}><Plus />{label}</button>
  const item = (name: string, detail: string, action: Action, remove: SettingsChange) =>
    <div className="kv-row" key={name}>
      <div className="kv-main"><strong>{name}</strong><div className="kv-meta">{detail}</div></div>
      <div className="icon-actions">
        <IconButton label={'编辑 ' + name} onClick={() => edit(action)}><Pencil /></IconButton>
        <IconButton label={'删除 ' + name} className="is-danger" onClick={() => edit({ kind: 'remove', name, body: remove })}><Trash2 /></IconButton>
      </div>
    </div>
  return <Dialog.Root open onOpenChange={open => { if (!open) close() }}><Dialog.Portal>
    <Dialog.Overlay className="modal-backdrop">
      <Dialog.Content className="modal local-settings" aria-describedby={undefined}>
        <div className="modal-head"><Dialog.Title className="modal-title">开发配置</Dialog.Title>
          <Dialog.Close className="icon-btn" aria-label="关闭"><X /></Dialog.Close></div>
        <div className="modal-scroll modal-body">
          <span className="muted">仅当前项目可用。配置保存在本机，不会随 Profile 上传。</span>
          <section className="panel">
            <div className="panel-header"><h2 className="panel-title"><Boxes />模型</h2>{add('添加连接', { kind: 'provider' })}</div>
            <div className="kv-row">
              <div className="kv-main">默认模型　{data.defaultModel ? data.defaultModel.provider + ' / ' + data.defaultModel.model : '未设置'}</div>
              <button className="btn btn-ghost btn-sm" disabled={!data.providers.length} onClick={() => {
                select(data.defaultModel); edit({ kind: 'default' })
              }}>设置默认模型</button>
            </div>
            {data.providers.map(p => item(p.id, p.name + ' · ' + p.baseURL + ' · ' + p.models.length + ' 个模型',
              { kind: 'provider', current: p }, { kind: 'provider', id: p.id, value: null }))}
          </section>
          <section className="panel">
            <div className="panel-header"><h2 className="panel-title"><Database />业务数据库</h2>{add('添加数据库', { kind: 'database' })}</div>
            {data.databases.map(db => item(db.slot, db.type + ' · ' + db.target + (db.readonly ? ' · 只读' : ' · 读写') + ' · 连接池 ' + db.poolSize,
              { kind: 'database', current: db }, { kind: 'removeDatabase', slot: db.slot }))}
          </section>
          <section className="panel">
            <div className="panel-header"><h2 className="panel-title"><KeyRound />业务凭据</h2>{add('添加凭据', { kind: 'secret' })}</div>
            {data.secrets.map(ref => item(ref, '已设置', { kind: 'secret', ref }, { kind: 'secret', ref, value: null }))}
          </section>
        </div>
        {action?.kind === 'provider' && <ProviderEditor providers={data.providers} current={action.current} catalog={catalog}
          close={done} save={(id, value) => save({ kind: 'provider', id, value })} />}
        {action?.kind === 'default' && <Editor title="设置默认模型" onClose={done} save={() => save({ kind: 'default', value: model })}>
          <ModelSelect providers={data.providers} value={model} onChange={m => select(m ?? null)} empty="不设置默认模型" />
          <span className="field-hint">只影响尚未选模的会话。</span></Editor>}
        {action?.kind === 'database' && <DatabaseEditor current={action.current} close={done} />}
        {action?.kind === 'secret' && <Editor title={action.ref ? '替换凭据' : '添加凭据'} onClose={done} save={form => {
          const ref = field(form, 'ref')
          if (!action.ref && data.secrets.includes(ref)) throw new Error('凭据名已存在，请编辑已有凭据。')
          return save({ kind: 'secret', ref, value: String(form.get('value')) })
        }}>
          <label className="field">名称<input className="input mono" required name="ref" readOnly={!!action.ref}
            defaultValue={action.ref} pattern="[A-Za-z_][A-Za-z0-9_]{0,159}" placeholder="SERVICE_KEY" /></label>
          <label className="field">新值<input className="input" required name="value" type="password" autoComplete="new-password" /></label>
        </Editor>}
        {action?.kind === 'remove' && <Editor title={'删除 ' + action.name} destructive submit="删除" onClose={done}
          save={() => save(action.body)}>确认从当前项目移除该配置及其凭据？</Editor>}
      </Dialog.Content>
    </Dialog.Overlay>
  </Dialog.Portal></Dialog.Root>
}
