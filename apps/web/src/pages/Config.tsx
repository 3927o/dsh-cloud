import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Database as DatabaseIcon, Eye, EyeOff, KeyRound, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { useAdmin, useApi, useKeys, type Agent, type ApiKey, type Credential, type Database } from '../api'
import { CopyButton, Editor, Feedback, IconButton, PageHeader, date, field, short } from '../ui'
import { DatabaseEditor, DatabaseRow, SessionDatabasePanel } from './Databases'
import { Models } from './Models'
import './config.css'

const tabs = ['全部', '模型', '数据库', '凭据', 'API Keys'] as const
type Modal =
  | { kind: 'database'; item?: Database }
  | { kind: 'credential'; ref?: string }
  | { kind: 'key' }
  | { kind: 'remove'; title: string; path: string; keyId?: string }

export function Config({ agent, onStorageChange }: { agent: Agent; onStorageChange: () => void }) {
  const [tab, setTab] = useState<string>('全部')
  const [modal, setModal] = useState<Modal>()
  const [newKey, setNewKey] = useState<string>()
  const root = '/agents/' + agent.id
  const databases = useAdmin<Database[]>(root + '/databases')
  const credentials = useAdmin<Credential[]>(root + '/credentials')
  const keys = useKeys(agent.id)
  const api = useApi()
  const cache = useQueryClient()
  const counts: Partial<Record<typeof tabs[number], number>> = {
    数据库: databases.data && databases.data.length + 1, 凭据: credentials.data?.length, 'API Keys': keys.data?.length,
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
        <button className={'btn btn-sm ' + (open.kind === 'key' ? 'btn-primary' : 'btn-secondary')} onClick={() => setModal(open)}>
          <Plus />{action}
        </button>
      </div>
      {query.error || query.isPending ? <Feedback error={query.error} /> : content}
    </section>
  }

  return <div className="page-container config-page">
    <PageHeader title="运行配置" subtitle={agent.name + ' 的模型、数据库、凭据与调用密钥'}>
      <div className="segmented" role="group" aria-label="配置类别">
        {tabs.map(name => <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}
          className={'segmented-btn' + (tab === name ? ' is-active' : '')}>
          {name}{counts[name] != null && <span className="tab-count">{counts[name]}</span>}
        </button>)}
      </div>
    </PageHeader>
    <div className="config-stack">
      {(tab === '全部' || tab === '模型') && <Models path={root + '/models'} />}
      {(tab === '全部' || tab === '数据库') &&
        <SessionDatabasePanel path={root + '/session-database'} onChange={onStorageChange} />}
      {panel('数据库', '绑定数据库', { kind: 'database' }, databases, databases.data?.length ? <>
        <div className="inline-note"><span className="dot dot-warning" />修改数据库绑定后，需要重启对应 Worker 才会生效。</div>
        {databases.data.map(db => <DatabaseRow key={db.slot + db.updatedAt} db={db} path={root + '/databases/' + db.slot}
          edit={() => setModal({ kind: 'database', item: db })}
          remove={() => setModal({ kind: 'remove', title: '删除绑定 ' + db.slot, path: '/databases/' + db.slot })} />)}
      </> : <Feedback>如 Profile 声明了数据库槽位，请按槽位名称绑定 PostgreSQL 或 MySQL。</Feedback>)}
      {panel('凭据', '新增凭据', { kind: 'credential' }, credentials, credentials.data?.length ? credentials.data.map(c =>
        <div className="kv-row" key={c.ref}>
          <div className="kv-main"><strong className="mono">{c.ref}</strong>
            <div className="kv-meta mono">{c.preview} · 更新于 {date(c.updatedAt)}</div></div>
          <div className="icon-actions">
            <IconButton className="is-bordered" label="更新密钥" onClick={() => setModal({ kind: 'credential', ref: c.ref })}><Pencil /></IconButton>
            <IconButton className="is-bordered is-danger" label="删除凭据"
              onClick={() => setModal({ kind: 'remove', title: '删除凭据 ' + c.ref, path: '/credentials/' + c.ref })}><Trash2 /></IconButton>
          </div>
        </div>) : <Feedback>暂无业务凭据。可按 Profile 中引用的名称添加密钥。</Feedback>)}
      {panel('API Keys', '生成密钥', { kind: 'key' }, keys, keys.data?.length ? keys.data.map(k =>
        <KeyRow key={k.id} item={k} fresh={k.id === newKey}
          revoke={() => setModal({ kind: 'remove', title: '吊销密钥 ' + (k.name || short(k.id)), path: '/api-keys', keyId: k.id })} />
      ) : <Feedback>暂无可用密钥。生成后即可在 Playground 调试或通过 API 调用。</Feedback>)}
    </div>
    {modal?.kind === 'database' && <DatabaseEditor root={root} current={modal.item} close={close} />}
    {modal?.kind === 'credential' && <Editor title={modal.ref ? '更新凭据' : '新增凭据'} onClose={close} save={async form => {
      const ref = field(form, 'ref')
      if (!modal.ref && credentials.data?.some(c => c.ref === ref)) throw new Error('凭据已存在，请使用更新按钮。')
      await api.admin(root + '/credentials/' + ref, 'PUT', { value: form.get('value') })
      await refresh()
    }}>
      <label className="field">凭据名称<input className="input mono" name="ref" pattern="[A-Za-z_][A-Za-z0-9_]*" maxLength={128}
        required defaultValue={modal.ref} readOnly={!!modal.ref} placeholder="ORDER_API_KEY" /></label>
      <label className="field">密钥<input className="input" type="password" name="value" autoComplete="off" required /></label>
    </Editor>}
    {modal?.kind === 'key' && <Editor title="生成 API Key" submit="生成" onClose={close} save={async form => {
      const key = await api.admin<{ id: string }>(root + '/api-keys', 'POST', { name: field(form, 'name') || undefined })
      setNewKey(key.id)
      await refresh()
    }}>
      <label className="field">密钥名称（可选）<input className="input" name="name" maxLength={128} /></label>
      <span className="field-hint">生成后可以在列表中反复查看和复制。</span>
    </Editor>}
    {modal?.kind === 'remove' && <Editor destructive title={modal.title} submit={modal.keyId ? '吊销' : '删除'} onClose={close} save={async () => {
      await api.admin(root + modal.path, 'DELETE', modal.keyId ? { keyId: modal.keyId } : undefined)
      await refresh()
    }}>
      {modal.keyId ? '吊销后，使用该密钥的新请求会被拒绝。确认吊销？' : '此操作无法撤销，确认删除？'}
    </Editor>}
  </div>
}

function KeyRow({ item, fresh, revoke }: { item: ApiKey; fresh: boolean; revoke: () => void }) {
  const [shown, setShown] = useState(false)
  return <div className="kv-row">
    <div className="kv-main">
      <strong title={item.id}>{item.name || short(item.id)} {fresh && <span className="pill pill-success">新生成</span>}</strong>
      <div className="kv-meta mono">
        <span>{item.key ? shown ? item.key : item.key.slice(0, 10) + '••••' : '历史密钥，无法恢复原文'}</span>
        <span>最近使用 {item.lastUsedAt ? date(item.lastUsedAt) : '暂无记录'}</span>
      </div>
    </div>
    <div className="icon-actions">
      {item.key && <>
        <IconButton label={shown ? '隐藏密钥' : '查看明文'} onClick={() => setShown(!shown)}>{shown ? <EyeOff /> : <Eye />}</IconButton>
        <CopyButton text={item.key} label="复制密钥" />
      </>}
      <IconButton label="吊销密钥" className="is-danger is-bordered" onClick={revoke}><Trash2 /></IconButton>
    </div>
  </div>
}
