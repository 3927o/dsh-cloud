import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Boxes, Pencil, Plus, Trash2 } from 'lucide-react'
import { type AgentModels, type ModelConfig, type ModelProvider, type ModelSelection } from '@dsh-cloud/contracts'
import { usePlatform, platform, useWorkspace } from '../api'
import { Editor, Feedback, IconButton, PageHeader } from '../ui'
import { label, ModelSelect, protocolNames, ProviderEditor } from './ModelFields'

function CloudProviderEditor(props: Omit<React.ComponentProps<typeof ProviderEditor>, 'catalog' | 'shared'>) {
  const catalog = usePlatform<ModelProvider[]>('/models/catalog')
  return <ProviderEditor {...props} shared catalog={catalog} />
}

type Action = { type: 'edit'; provider?: ModelProvider } | { type: 'remove'; provider: ModelProvider }

export function ModelLibrary() {
  const { path, owner, name } = useWorkspace()
  const [action, setAction] = useState<Action>()
  const cache = useQueryClient()
  const { data, error } = usePlatform<ModelProvider[]>(path + '/models/providers')
  const close = () => setAction(undefined)
  const save = async (id: string, body?: unknown) => {
    await platform(path + '/models/providers/' + id, body ? 'PUT' : 'DELETE', body)
    await cache.invalidateQueries()
  }
  return <div className="page-container">
    <PageHeader title="模型库" subtitle={name + ' 的共享连接。Agent 仅能使用运行配置中已授权的模型。'}>
      {owner && <button className="btn btn-primary" disabled={!data} onClick={() => setAction({ type: 'edit' })}><Plus />添加连接</button>}
    </PageHeader>
    <section className="panel model-panel">
      <div className="panel-header"><h2 className="panel-title"><Boxes size={17} />模型连接<span className="muted">{data?.length}</span></h2></div>
      {error || !data ? <Feedback error={error} /> : !data.length ? <Feedback>暂无连接。空间所有者可添加服务商并启用模型。</Feedback> :
        data.map(p => <div className="kv-row" key={p.id}>
          <div className="kv-main">
            <strong>{label(p)}</strong>
            <div className="kv-meta"><span>{protocolNames[p.protocol]}</span><span>{p.baseURL}</span>密钥已设置</div>
            <div className="row">{p.models.length ? p.models.map(m => <span className="code-chip" key={m.id}>{label(m)}</span>) : '未添加模型'}</div>
          </div>
          {owner && <div className="icon-actions">
            <IconButton label={'编辑连接 ' + p.id} className="is-bordered" onClick={() => setAction({ type: 'edit', provider: p })}><Pencil /></IconButton>
            <IconButton label={'删除连接 ' + p.id} className="is-bordered is-danger" onClick={() => setAction({ type: 'remove', provider: p })}><Trash2 /></IconButton>
          </div>}
        </div>)}
    </section>
    {data && action?.type === 'edit' && <CloudProviderEditor providers={data} current={action.provider} close={close} save={save} />}
    {action?.type === 'remove' && <Editor destructive title={'删除连接 ' + action.provider.id} submit="删除" onClose={close}
      save={() => save(action.provider.id)}>删除后将移除此连接的所有模型和密钥。已有 Agent 授权时需先取消授权。</Editor>}
  </div>
}

export function Models({ path }: { path: string }) {
  const workspace = useWorkspace()
  const cache = useQueryClient()
  const library = usePlatform<ModelProvider[]>(workspace.path + '/models/providers')
  const { data, error } = usePlatform<AgentModels>(path)
  const [editing, setEditing] = useState<ModelProvider | 'default'>()
  const close = () => setEditing(undefined)
  async function save(route: string, body: unknown) {
    await platform(path + route, 'PUT', body)
    await cache.invalidateQueries({ queryKey: [path] })
  }
  const granted = (id: string) => data?.providers.find(p => p.id === id)?.models ?? []
  return <section className="panel model-panel">
    <div className="panel-header">
      <h2 className="panel-title"><Boxes size={17} />模型<span className="muted">按连接授权</span></h2>
      {workspace.canEdit && !!data?.providers.length &&
        <button className="btn btn-sm btn-secondary" onClick={() => setEditing('default')}>设置默认模型</button>}
    </div>
    {error || library.error || !data || !library.data ? <Feedback error={error || library.error} /> : !library.data.length ?
      <Feedback>空间模型库还没有连接，请由空间所有者添加。</Feedback> : <>
        <div className="kv-row">
          <div className="kv-main"><strong>默认模型　{data.defaultModel ? data.defaultModel.provider + ' / ' + data.defaultModel.model : '未设置'}</strong>
            <div className="kv-meta">仅用于尚未选择模型的会话。已有会话保留原选择。</div>
          </div>
        </div>
        {library.data.map(p => <div className="kv-row" key={p.id}>
          <div className="kv-main">
            <strong>{label(p)}</strong>
            <div className="row">{granted(p.id).length ? granted(p.id).map(m => <span className="code-chip" key={m.id}>{label(m)}</span>) :
              <span className="muted">{p.models.length ? '未授权' : '空间尚未启用模型'}</span>}</div>
          </div>
          {workspace.canEdit && !!p.models.length && <button className="btn btn-sm btn-secondary" onClick={() => setEditing(p)}>选择模型</button>}
        </div>)}
        {editing === 'default' ? <DefaultEditor data={data} close={close} save={model => save('/default', { model })} /> :
          editing && <GrantEditor provider={editing} granted={granted(editing.id)} current={data.defaultModel} close={close}
            save={modelIds => save('/grants/' + editing.id, { modelIds })} />}
      </>}
  </section>
}

function GrantEditor({ provider, granted, current, close, save }: {
  provider: ModelProvider; granted: ModelConfig[]; current: ModelSelection | null; close: () => void; save: (ids: string[]) => Promise<void>
}) {
  const [ids, setIds] = useState(granted.map(m => m.id))
  const all = ids.length === provider.models.length
  return <Editor title={'选择模型 · ' + provider.name} onClose={close} save={() => save(ids)}>
    <div className="spread"><strong>已授权 {ids.length} / {provider.models.length}</strong>
      <button className="btn btn-sm btn-secondary" type="button" onClick={() => setIds(all ? [] : provider.models.map(m => m.id))}>
        {all ? '取消全选' : '全选'}</button></div>
    <div className="model-candidates">{provider.models.map(model => <label key={model.id}>
      <input type="checkbox" checked={ids.includes(model.id)} onChange={e => setIds(e.target.checked ? [...ids, model.id] : ids.filter(id => id !== model.id))} />
      {label(model)}</label>)}</div>
    <span className="field-hint">勾选后，该 Agent 的所有版本均可读取此连接的密钥。取消全部授权将移除该连接的凭据。</span>
    {current?.provider === provider.id && !ids.includes(current.model) && <span className="model-warning">保存后将同时清空默认模型。</span>}
  </Editor>
}

function DefaultEditor({ data, close, save }: { data: AgentModels; close: () => void; save: (model: ModelSelection | null) => Promise<void> }) {
  const [model, setModel] = useState(data.defaultModel)
  return <Editor title="设置默认模型" onClose={close} save={() => save(model)}>
    <label className="field">默认模型<ModelSelect providers={data.providers} value={model} onChange={m => setModel(m ?? null)} empty="不设置默认模型" /></label>
    <span className="field-hint">留空时，尚未选模的会话需在下次发送消息时指定模型。</span>
  </Editor>
}
