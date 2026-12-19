import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Boxes, Pencil, Plus, Trash2, X } from 'lucide-react'
import { protocols, providerPattern, reasoningLevels, type AgentModels, type ModelConfig, type ModelProvider, type ModelSelection } from '@dsh-cloud/contracts'
import { usePlatform, platform, useWorkspace } from '../api'
import { Editor, Feedback, IconButton, PageHeader, field } from '../ui'
import './models.css'

const protocolNames = {
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
}
const label = ({ name, id }: { name?: string; id: string }) => name && name !== id ? name + ' · ' + id : id
const valueOf = (s?: ModelSelection | null) => s ? JSON.stringify([s.provider, s.model]) : ''

export function ModelSelect({ providers, value, onChange, empty, disabled }: {
  providers: ModelProvider[]; value?: ModelSelection | null; onChange: (model?: ModelSelection) => void; empty: string; disabled?: boolean
}) {
  const missing = value && !providers.some(p => p.id === value.provider && p.models.some(m => m.id === value.model))
  return <select className="select model-select" aria-label="选择模型" disabled={disabled} value={valueOf(value)}
    onChange={event => {
      if (!event.target.value) return onChange()
      const [provider, model] = JSON.parse(event.target.value)
      onChange({ provider, model })
    }}>
    <option value="">{empty}</option>
    {missing && <option value={valueOf(value)} disabled>{value.provider} / {value.model} 已移除，请重选</option>}
    {providers.map(p => p.models.length > 0 && <optgroup key={p.id} label={label(p)}>
      {p.models.map(m => <option key={m.id} value={valueOf({ provider: p.id, model: m.id })}>{p.id} / {label(m)}</option>)}
    </optgroup>)}
  </select>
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
    {data && action?.type === 'edit' && <ProviderEditor providers={data} current={action.provider} close={close} save={save} />}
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

function ProviderEditor({ providers, current, close, save }: {
  providers: ModelProvider[]; current?: ModelProvider; close: () => void; save: (route: string, body: unknown) => Promise<void>
}) {
  const catalog = usePlatform<ModelProvider[]>('/models/catalog')
  const [preset, setPreset] = useState(current?.id ?? '')
  const [id, setId] = useState(current?.id ?? '')
  const [name, setName] = useState(current?.name ?? '')
  const [baseURL, setURL] = useState(current?.baseURL ?? '')
  const [protocol, setProtocol] = useState(current?.protocol ?? protocols[0])
  const [models, setModels] = useState<ModelConfig[]>(current?.models ?? [])
  const changed = current && current.baseURL !== baseURL.trim()
  const candidates = catalog.data?.find(p => p.id === preset)?.models
  const removed = current?.models.some(m => !models.some(n => n.id === m.id))
  return <Editor title={current ? '编辑模型连接' : '添加模型连接'} onClose={close} save={async form => {
    if (!current && providers.some(p => p.id === id)) throw new Error('连接 ID 已存在，请编辑已有连接。')
    await save(id, { name: name.trim(), protocol, baseURL: baseURL.trim(), apiKey: field(form, 'key') || undefined,
      previousBaseURL: changed ? current.baseURL : undefined, models })
  }}>
    <label className="field">服务商预设<select className="select" value={candidates ? preset : ''} onChange={e => {
      setPreset(e.target.value)
      const p = catalog.data?.find(p => p.id === e.target.value)
      if (!p) return
      if (!current) { setId(p.id); setName(p.name) }
      setProtocol(p.protocol)
      setURL(p.baseURL)
    }}>
      <option value="">自定义服务</option>
      {catalog.data?.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select></label>
    {catalog.error && <span className="field-hint" role="alert">内置目录加载失败，可手动填写连接和模型。</span>}
    <div className="model-pair">
      <label className="field">连接名称<input className="input" required maxLength={128} value={name} onChange={e => setName(e.target.value)} placeholder="商城网关" /></label>
      <label className="field">连接 ID<input className="input mono" required readOnly={!!current} pattern={providerPattern} title="小写字母开头，仅用小写字母、数字和连字符"
        value={id} onChange={e => setId(e.target.value)} placeholder="shop" maxLength={64} /></label>
    </div>
    <label className="field">协议<select className="select" value={protocol} onChange={e => setProtocol(e.target.value as ModelProvider['protocol'])}>
      {protocols.map(p => <option key={p} value={p}>{protocolNames[p]}</option>)}
    </select></label>
    <label className="field">服务地址<input type="url" required className="input mono" value={baseURL} placeholder="https://gateway.example.com/v1"
      onChange={e => setURL(e.target.value)} /></label>
    {changed && <label key={baseURL} className="model-warning"><input type="checkbox" required />确认更换服务地址。旧会话续聊或当前任务继续执行时，历史消息和工具结果可能发往新地址。</label>}
    <label className="field">服务密钥<input className="input" type="password" required={!current || changed} autoComplete="new-password" name="key"
      placeholder={changed ? '请重新填写新地址的密钥' : current ? '已设置，留空保留原密钥' : '填写服务商 API Key'} /></label>
    {candidates && <details className="model-candidates"><summary>从内置目录勾选模型（{candidates.length}）</summary>
      <div>{candidates.map(m => <label key={m.id}><input type="checkbox" checked={models.some(x => x.id === m.id)}
        onChange={e => setModels(e.target.checked ? [...models, m] : models.filter(x => x.id !== m.id))} />{label(m)}</label>)}</div>
    </details>}
    <div className="spread"><strong>可用模型 · {models.length}</strong><button type="button" className="btn btn-sm btn-secondary"
      onClick={() => setModels([...models, { id: '' }])}><Plus />手动添加</button></div>
    {models.map((m, index) => <ModelFields key={index} model={m}
      update={patch => setModels(models.map((model, i) => i === index ? { ...model, ...patch } : model))}
      remove={() => setModels(models.filter((_, i) => i !== index))} />)}
    {removed && <span className="model-warning">移除已授权的模型前，请先在相关 Agent 的运行配置中取消授权。</span>}
  </Editor>
}

function ModelFields({ model, update, remove }: { model: ModelConfig; update: (patch: Partial<ModelConfig>) => void; remove: () => void }) {
  const efforts = model.reasoningEfforts
  return <div className="model-fields">
    <div className="spread">
      <label className="field">模型 ID<input className="input mono" required pattern="\S+" maxLength={256} value={model.id}
        onChange={e => update({ id: e.target.value })} placeholder="chat-fast" /></label>
      <IconButton label="移除模型" className="is-danger" onClick={remove}><X /></IconButton>
    </div>
    <details><summary>名称与能力参数</summary>
      <label className="field">显示名称<input className="input" value={model.name ?? ''} maxLength={128} placeholder="默认使用模型 ID"
        onChange={e => update({ name: e.target.value || undefined })} /></label>
      <div className="model-pair">
        {(['contextWindow', 'maxTokens'] as const).map(key => <label key={key} className="field">{key === 'contextWindow' ? '上下文窗口' : '输出上限'}
          <input className="input" type="number" min={1} placeholder="适配器默认" value={model[key] ?? ''}
            onChange={e => update({ [key]: e.target.value ? e.target.valueAsNumber : undefined })} /></label>)}
      </div>
      <label className="field">输入类型<select className="select" value={model.input?.length === 2 ? 'text,image' : model.input?.[0] ?? ''}
        onChange={e => update({ input: e.target.value ? e.target.value.split(',') as ModelConfig['input'] : undefined })}>
        <option value="">适配器默认</option><option value="text">文本</option><option value="text,image">文本与图片</option>
        <option value="image">仅图片（无法用于文本对话）</option>
      </select></label>
      <label><input type="checkbox" checked={!!efforts} onChange={e => update({ reasoningEfforts: e.target.checked ? [] : undefined })} />指定支持的推理强度</label>
      {efforts && <div className="model-levels">{reasoningLevels.map(level => <label key={level}><input type="checkbox" checked={efforts.includes(level)}
        onChange={e => update({ reasoningEfforts: e.target.checked ? [...efforts, level] : efforts.filter(x => x !== level) })} />{level}</label>)}
        <span className="field-hint">全部取消表示不支持推理。</span></div>}
    </details>
  </div>
}
