import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { ChevronDown, ChevronUp, CircleCheck, CircleMinus, CircleX, History, PackageOpen, SquareTerminal, Upload } from 'lucide-react'
import { usePlatform, platform, useWorkspace, type Agent, type SystemInfo, type Version, type VersionDetail } from '../api'
import { CopyButton, Editor, EmptyState, Feedback, IconButton, Meta, PageHeader, Status, date, short, sessionDatabaseText, versionStatus, versionStatusText } from '../ui'
import './versions.css'

export function Versions({ agent, system }: { agent: Agent; system: SystemInfo }) {
  const [selected, select] = useState<string>()
  const [uploading, setUploading] = useState(false)
  const path = `/agents/${agent.id}/versions`
  const { data: versions, error } = usePlatform<Version[]>(path)
  const active = versions?.find(v => v.isActive)
  const choice = versions?.find(v => v.id === selected) || active || versions?.[0]
  const workspace = useWorkspace()
  const cache = useQueryClient()
  const maxMB = system.maxUploadBytes / 1048576
  const uploadButton = workspace.canEdit && <button className="btn btn-primary" onClick={() => setUploading(true)}><Upload />上传版本</button>

  async function upload(body: FormData) {
    const file = body.get('file') as File
    if (!file.size) throw new Error('压缩包为空，请重新选择文件。')
    if (file.size > system.maxUploadBytes) throw new Error(`文件超过 ${maxMB} MiB`)
    const version = await platform<VersionDetail>(path, 'POST', body)
    await cache.invalidateQueries()
    cache.setQueryData([path + '/' + version.id], version)
    select(version.id)
  }

  return <div className="page-container">
    <PageHeader title="版本管理" subtitle={agent.name + ' 的 Profile 版本与预检记录'}>
      {choice && uploadButton}
    </PageHeader>
    {uploading && <Editor title="上传 Profile" submit="上传并预检" save={upload} onClose={() => setUploading(false)}>
      <label className="field">Profile 压缩包（.tgz 或 .tar.gz，最大 {maxMB} MiB）
        <input type="file" className="dropzone" name="file" accept=".tgz,.tar.gz" required />
        <span className="field-hint">根目录需包含 package.json 和 pnpm-lock.yaml。</span>
      </label>
      <label className="field">变更说明（可选）<input className="input" name="summary" placeholder="简述本次更新，方便回滚时查找" /></label>
      <span className="field-hint">预检会在本机运行代码，请只上传可信的 Profile。新版本需要手动激活。</span>
    </Editor>}
    {error || !versions ? <Feedback error={error} /> : !choice ? <EmptyState icon={PackageOpen} title="上传第一个版本"
      hint={`选择 .tgz 或 .tar.gz 格式的 Profile 压缩包（最大 ${maxMB} MiB）。预检通过并配置会话库后即可激活。`}>
      {uploadButton}
    </EmptyState> : <>
      <section className="prod-banner" aria-label="当前版本">
        <div className="prod-banner-top">
          <div>
            <div className="meta-cell-label">当前版本</div>
            <div className="prod-version-title">{active ? <>
              <span className="prod-version-id" title={active.id}>{short(active.id)}</span>
              <Status value="active" /><span className="muted">{date(active.createdAt)}</span>
            </> : '尚未激活版本'}</div>
          </div>
          {active && <Link className="btn btn-secondary btn-sm" to={'/' + workspace.id + '/playground/' + agent.id}><SquareTerminal />调试当前版本</Link>}
        </div>
        <div className="prod-meta-grid">
          <Meta label="SHA256"><span className="mono">{active?.archiveSha256?.slice(0, 14) || '—'}</span>
            {active?.archiveSha256 && <CopyButton label="复制 SHA256" text={active.archiveSha256} />}</Meta>
          <Meta label="任务与排空版本">{agent.runningRuns} 执行 · {agent.queuedRuns} 排队 · {agent.drainingVersionCount} 排空</Meta>
          <Meta label="会话库">{sessionDatabaseText(agent)}</Meta>
          <Meta label="运行时"><span className="mono">DSH {system.dshVersion}</span></Meta>
        </div>
      </section>
      <div className="versions-split">
        <label className="field version-picker">选择要查看的版本
          <select className="select" value={choice.id} onChange={e => select(e.target.value)}>
            {versions.map(v => <option key={v.id} value={v.id}>
              {short(v.id)} · {versionStatusText(v)} · {v.summary || date(v.createdAt)}
            </option>)}
          </select>
        </label>
        <section className="panel version-history">
          <div className="panel-header"><h2 className="panel-title"><History size={17} />历史版本</h2><span className="muted mono">{versions.length}</span></div>
          <div className="version-options">
            {versions.map(v => <button key={v.id} className={'version-list-item' + (v === choice ? ' is-selected' : '')}
              aria-pressed={v === choice} onClick={() => select(v.id)}>
              <div className="version-item-row"><strong className="mono" title={v.id}>{short(v.id)}</strong>
                <Status value={versionStatus(v)} /></div>
              {v.summary && <span className="truncate" title={v.summary}>{v.summary}</span>}
              <div className="version-item-sub mono">{date(v.createdAt)}
                <span>{v.archiveSize == null ? '—' : (v.archiveSize / 1024).toFixed(1) + ' KiB'}</span></div>
            </button>)}
          </div>
        </section>
        <Inspection key={choice.id} path={path + '/' + choice.id} agentId={agent.id} />
      </div>
    </>}
  </div>
}

function Inspection({ path, agentId }: { path: string; agentId: string }) {
  const { data: version, error } = usePlatform<VersionDetail>(path)
  const [collapsed, setCollapsed] = useState(false)
  const workspace = useWorkspace()
  const cache = useQueryClient()
  const activation = useMutation({
    mutationFn: () => platform(path + '/activate', 'POST'),
    onSuccess: () => cache.invalidateQueries(),
  })
  if (error || !version) return <Feedback error={error} />
  const report = version.preflightReport
  const checks = report?.checks ?? []
  const logs = [report?.buildLog, ...(report?.logs || []).map(l => `[${l.level}] ${l.message}`), report?.error].filter(Boolean).join('\n')
  return <section className="panel">
    <div className="panel-header">
      <h2 className="panel-title">预检结果 <span className="code-chip">{short(version.id)}</span>
        {version.status === 'ready' && checks.length ? <span className="pill pill-success">
          {checks.filter(c => c.status === 'passed').length}/{checks.length} 通过{report?.durationMs != null && ` · ${report.durationMs}ms`}
        </span> : <Status value={version.status} />}
      </h2>
      {workspace.canEdit && version.canActivate && <button className="btn btn-primary btn-sm" disabled={activation.isPending} onClick={() => activation.mutate()}>
        {activation.isPending ? '正在激活…' : '激活此版本'}</button>}
    </div>
    <div className="audit-body">
      <div>{version.summary}<div className="row muted mono"><span>{version.id}</span><CopyButton label="复制版本 ID" text={version.id} /></div></div>
      {version.status === 'ready' && !version.isActive && !version.canActivate &&
        <div className="inline-note">激活此版本前，请先配置会话库。
          <Link to={'/' + workspace.id + '/config/' + agentId}>前往配置</Link>
        </div>}
      {activation.error && <div className="error" role="alert">{activation.error.message}</div>}
      {report?.error && <div className="error">{report.stage && <strong>{report.stage} · </strong>}{report.error}</div>}
      {checks.length > 0 && <div>
        <div className="section-label">检查项</div>
        <div className="audit-grid">{checks.map(check => {
          const Icon = { passed: CircleCheck, failed: CircleX, skipped: CircleMinus }[check.status]
          return <div key={check.id} className={'audit-check' + (check.status === 'failed' ? ' is-fail' : '')}>
            <Icon size={16} color={check.status === 'passed' ? 'var(--success)' : check.status === 'failed' ? 'var(--danger)' : 'var(--text-muted)'} />
            <div><div className="audit-check-title">{check.title}{check.status === 'skipped' && ' · 跳过'}</div>
              <div className="audit-check-desc">{check.detail}</div></div>
          </div>
        })}</div>
      </div>}
      <div className="terminal-box">
        <div className="terminal-header">构建日志<div className="icon-actions">
          {!!logs && <CopyButton dark text={logs} label="复制日志" />}
          <IconButton className="is-dark" aria-expanded={!collapsed} label={collapsed ? '展开日志' : '折叠日志'} onClick={() => setCollapsed(!collapsed)}>
            {collapsed ? <ChevronDown /> : <ChevronUp />}
          </IconButton>
        </div></div>
        {!collapsed && <pre className="terminal-body">{logs || '暂无日志'}</pre>}
      </div>
    </div>
  </section>
}
