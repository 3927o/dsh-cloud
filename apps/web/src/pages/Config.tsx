import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Database as DatabaseIcon, Eye, EyeOff, KeyRound, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { usePlatform, platform, useWorkspace, useKeys, type Agent, type ApiKey, type Credential, type Database } from '../api'
import { CopyButton, Editor, Feedback, IconButton, PageHeader, date, field, short } from '../ui'
import { BindingEditor, DatabaseRow, SessionDatabasePanel } from './Databases'
import { Models } from './Models'
import './config.css'

const tabs = ['全部', '模型', '数据库', '凭据', 'API Keys'] as const
type Modal =
  | { kind: 'database'; item?: Database }
  | { kind: 'credential'; ref?: string }
  | { kind: 'key' }
  | { kind: 'remove'; title: string; path: string; keyId?: string }

export function Config({ agent }: { agent: Agent }) {
  const { canEdit } = useWorkspace()
  const [tab, setTab] = useState<string>('全部')
  const [modal, setModal] = useState<Modal>()
  const [newKey, setNewKey] = useState<string>()
  const root = '/agents/' + agent.id
  const databases = usePlatform<Database[]>(root + '/databases')
  const credentials = usePlatform<Credential[]>(root + '/credentials')
  const keys = useKeys(agent.id)
  const cache = useQueryClient()
  const counts: Partial<Record<typeof tabs[number], number>> = {
    数据库: databases.data && databases.data.length + Number(agent.sessionDatabaseConfigured), 凭据: credentials.data?.length, 'API Keys': keys.data?.length,
  }
  const close = () => setModal(undefined)
  const refresh = () => cache.invalidateQueries()

  function panel(name: string, action: string, open: Exclude<Modal, { kind: 'remove' }>, query: { error: Error | null; isPending: boolean }, content: ReactNode) {
    if (tab !== '全部' && tab !== name) return null
    const Icon = { database: DatabaseIcon, credential: ShieldCheck, key: KeyRound }[open.kind]
    return <section className="panel">
      <div className="panel-header">
        <h2 className="panel-title"><Icon size={17} />{name === '数据库' ? '业务数据库' : name}
          {name === '凭据' && <span className="muted">修改后立即生效</span>}
          {name === 'API Keys' && <span className="muted">用于 /v1 接口鉴权</span>}
        </h2>
        {canEdit && <button className={'btn btn-sm ' + (open.kind === 'key' ? 'btn-primary' : 'btn-secondary')}
          disabled={(open.kind === 'database' && !databases.data) || (open.kind === 'credential' && !credentials.isSuccess)} onClick={() => setModal(open)}>
          <Plus />{action}
        </button>}
      </div>
      {query.error || query.isPending ? <Feedback error={query.error} /> : content}
    </section>
  }

  return <div className="page-container config-page">
    <PageHeader title="运行配置" subtitle={agent.name + (canEdit ? ' 的模型、数据库、凭据与调用密钥' : ' 的模型、数据库与凭据概览')}>
      <div className="segmented" role="group" aria-label="配置类别">
        {tabs.filter(name => canEdit || name !== 'API Keys').map(name => <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}
          className={'segmented-btn' + (tab === name ? ' is-active' : '')}>
          {name}{counts[name] != null && <span className="tab-count">{counts[name]}</span>}
        </button>)}
      </div>
    </PageHeader>
    <div className="config-stack">
      {(tab === '全部' || tab === '模型') && <Models path={root + '/models'} />}
      {(tab === '全部' || tab === '数据库') &&
        <SessionDatabasePanel path={root + '/session-database'} />}
      {panel('数据库', '绑定业务库', { kind: 'database' }, databases, databases.data?.length ? <>
        {databases.data.map(db => <DatabaseRow key={db.slot + db.updatedAt} db={db}
          edit={() => setModal({ kind: 'database', item: db })}
          remove={() => setModal({ kind: 'remove', title: '解绑业务库 ' + db.slot, path: '/databases/' + db.slot })} />)}
      </> : <Feedback>从工作空间绑定业务库，插件通过 ctx.databases.get(名称) 使用。</Feedback>)}
      {panel('凭据', '新增凭据', { kind: 'credential' }, credentials, credentials.data?.length ? credentials.data.map(c =>
        <div className="kv-row" key={c.ref}>
          <div className="kv-main"><strong className="mono">{c.ref}</strong>
            <div className="kv-meta mono">{c.preview} · 更新于 {date(c.updatedAt)}</div></div>
          {canEdit && <div className="icon-actions">
            <IconButton className="is-bordered" label="更新密钥" onClick={() => setModal({ kind: 'credential', ref: c.ref })}><Pencil /></IconButton>
            <IconButton className="is-bordered is-danger" label="删除凭据"
              onClick={() => setModal({ kind: 'remove', title: '删除凭据 ' + c.ref, path: '/credentials/' + c.ref })}><Trash2 /></IconButton>
          </div>}
        </div>) : <Feedback>暂无业务凭据。可按 Profile 中引用的名称添加密钥。</Feedback>)}
      {canEdit && panel('API Keys', '生成密钥', { kind: 'key' }, keys, keys.data?.length ? keys.data.map(k =>
        <KeyRow key={k.id} item={k} fresh={k.id === newKey}
          revoke={() => setModal({ kind: 'remove', title: '吊销密钥 ' + (k.name || short(k.id)), path: '/api-keys', keyId: k.id })} />
      ) : <Feedback>暂无可用密钥。业务系统调用 /v1 时需要密钥，Playground 可直接调试。</Feedback>)}
    </div>
    {modal?.kind === 'database' && databases.data && <BindingEditor usage="business" path={root + '/databases'} current={modal.item} slots={databases.data} close={close} />}
    {modal?.kind === 'credential' && <Editor title={modal.ref ? '更新凭据' : '新增凭据'} onClose={close} save={async form => {
      const ref = field(form, 'ref')
      if (!modal.ref) {
        if (!credentials.isSuccess) throw new Error('无法核对凭据名称，请刷新后重试。')
        if (credentials.data.some(c => c.ref === ref)) throw new Error('凭据已存在，请使用更新按钮。')
      }
      await platform(root + '/credentials/' + ref, 'PUT', { value: form.get('value') })
      await refresh()
    }}>
      <label className="field">凭据名称<input className="input mono" name="ref" pattern="[A-Za-z_][A-Za-z0-9_]*" maxLength={128}
        required defaultValue={modal.ref} readOnly={!!modal.ref} placeholder="ORDER_API_KEY" /></label>
      <label className="field">密钥<input className="input" type="password" name="value" autoComplete="off" required /></label>
    </Editor>}
    {modal?.kind === 'key' && <Editor title="生成 API Key" submit="生成" onClose={close} save={async form => {
      const key = await platform<{ id: string }>(root + '/api-keys', 'POST', { name: field(form, 'name') || undefined })
      setNewKey(key.id)
      await refresh()
    }}>
      <label className="field">密钥名称（可选）<input className="input" name="name" maxLength={128} /></label>
      <span className="field-hint">生成后可以在列表中反复查看和复制。</span>
    </Editor>}
    {modal?.kind === 'remove' && <Editor destructive title={modal.title} submit={modal.keyId ? '吊销' : modal.path.startsWith('/databases/') ? '解绑' : '删除'} onClose={close} save={async () => {
      await platform(root + modal.path, 'DELETE', modal.keyId ? { keyId: modal.keyId } : undefined)
      await refresh()
    }}>
      {modal.keyId ? '吊销后，使用该密钥的新请求会被拒绝。确认吊销？' : modal.path.startsWith('/databases/') ? '仅解除当前槽位的绑定，空间数据库及其他槽位不受影响。' : '此操作无法撤销，确认删除？'}
    </Editor>}
  </div>
}

function KeyRow({ item, fresh, revoke }: { item: ApiKey; fresh: boolean; revoke: () => void }) {
  const [shown, setShown] = useState(false)
  return <div className="kv-row">
    <div className="kv-main">
      <strong title={item.id}>{item.name || short(item.id)} {fresh && <span className="pill pill-success">新生成</span>}</strong>
      <div className="kv-meta mono">
        <span>{shown ? item.key : item.key.slice(0, 10) + '••••'}</span>
        <span>最近使用 {item.lastUsedAt ? date(item.lastUsedAt) : '暂无记录'}</span>
      </div>
    </div>
    <div className="icon-actions">
      <IconButton label={shown ? '隐藏密钥' : '查看明文'} onClick={() => setShown(!shown)}>{shown ? <EyeOff /> : <Eye />}</IconButton>
      <CopyButton text={item.key} label="复制密钥" />
      <IconButton label="吊销密钥" className="is-danger is-bordered" onClick={revoke}><Trash2 /></IconButton>
    </div>
  </div>
}
