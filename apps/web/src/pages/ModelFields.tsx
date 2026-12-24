import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { protocols, providerPattern, reasoningLevels, type ModelConfig, type ModelProvider, type ModelSelection, type ProviderUpdate } from '@dsh-cloud/contracts'
import { Editor, IconButton, field } from '../ui'
import './models.css'

export const protocolNames = {
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
}
export const label = ({ name, id }: { name?: string; id: string }) => name && name !== id ? name + ' · ' + id : id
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

export function ProviderEditor({ providers, current, close, save, catalog, shared }: {
  catalog: { data?: ModelProvider[]; error?: Error | null }; shared?: boolean
  providers: ModelProvider[]; current?: ModelProvider; close: () => void; save: (route: string, body: ProviderUpdate) => Promise<void>
}) {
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
    {shared && removed && <span className="model-warning">移除已授权的模型前，请先在相关 Agent 的运行配置中取消授权。</span>}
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
