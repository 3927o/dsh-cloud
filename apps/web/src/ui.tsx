import { useRef, useState, type ReactNode, type ButtonHTMLAttributes, type SubmitEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, CircleAlert, Copy, LoaderCircle, X, type LucideIcon } from 'lucide-react'
import type { Agent, Version } from './api'

export const short = (id?: string | null) => id?.slice(0, 8) || '—'
const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false })
export const date = (ms: number) => formatter.format(ms)
export const slotsText = (a: Agent) => a.declaredSlots ? `已绑定 ${a.boundSlots}/${a.declaredSlots}` : '未声明'
export const errorText = (e: unknown) => e instanceof Error ? e.message : String(e)
export const field = (form: FormData, name: string) => String(form.get(name) ?? '').trim()

export function Brand() {
  return <span className="brand-mark"><img width="32" height="32" src={new URL('./mark.svg', import.meta.url).href} alt="" />dsh-cloud</span>
}

// 同一个 Agent 在列表、卡片和切换菜单中使用相同的像素图标，改名也不会改变图案。
export function AgentAvatar({ id }: { id: string }) {
  let hash = 0
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  const hue = [222, 168, 24, 195, 332][(hash >>> 0) % 5]
  return <svg className="agent-avatar" viewBox="-1.5 -1.5 8 8" aria-hidden="true" fill={`hsl(${hue} 66% 41%)`}
    style={{ backgroundColor: `hsl(${hue} 76% 95%)` }}>
    {Array.from({ length: 25 }, (_, i) => {
      const x = i % 5, y = Math.floor(i / 5)
      const filled = hash & (1 << (y * 3 + Math.min(x, 4 - x)))
      return (filled || i === 12) ? <rect key={i} x={x} y={y} width="1" height="1" rx=".12" /> : null
    })}
  </svg>
}

export function PageHeader({ title, subtitle, children }: { title: string; subtitle: string; children?: ReactNode }) {
  return <div className="page-header">
    <div className="page-header-left"><h1 className="page-title">{title}</h1><p className="page-subtitle" title={subtitle}>{subtitle}</p></div>
    {children}
  </div>
}

export function IconButton({ label, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" className={'icon-btn ' + className} title={label} aria-label={label} {...props} />
}

export function CopyButton({ text, label, dark }: { text: string; label: string; dark?: boolean }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      window.prompt('无法直接写入剪贴板，请手动复制', text)
    }
  }
  return <IconButton label={copied ? '已复制' : label} onClick={copy} className={dark ? 'is-dark' : ''}>
    {copied ? <Check color="var(--success-dot)" /> : <Copy />}
  </IconButton>
}

const badges = {
  active: ['success', '已激活'], draining: ['warning', '排空中'], empty: ['neutral', '未上传'],
  inactive: ['neutral', '未激活'], failed: ['danger', '失败'], building: ['accent', '构建中'], ready: ['neutral', '就绪'],
}
export function Status({ value }: { value: Agent['status'] | Version['status'] | 'draining' }) {
  const [color, text] = badges[value]
  return <span className={'pill status pill-' + color}>{text}</span>
}

export function versionStatus(version: Version) {
  return version.isActive ? 'active' : version.isDraining ? 'draining' : version.status
}
export const versionStatusText = (v: Version) => badges[versionStatus(v)][1]

export function Meta({ label, children }: { label: string; children: ReactNode }) {
  return <div><div className="meta-cell-label">{label}</div><div className="meta-cell-value">{children}</div></div>
}

export function Feedback({ error, children }: { error?: Error | null; children?: ReactNode }) {
  return <div className={'feedback' + (error ? ' error' : '')} role={error ? 'alert' : 'status'}>
    {error ? <><CircleAlert size={18} />{error.message}</> : children || <>
      <span className="sr-only">正在加载…</span><div className="skeleton" aria-hidden="true" />
    </>}
  </div>
}

export function EmptyState({ icon: Icon, title, hint, children }: {
  icon: LucideIcon; title: string; hint: string; children?: ReactNode
}) {
  return <div className="panel empty-state">
    <Icon size={34} strokeWidth={1.5} />
    <h2>{title}</h2><p>{hint}</p>{children}
  </div>
}

export function useSave(save: (data: FormData) => Promise<void>, onClose?: () => void) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try { await save(new FormData(event.currentTarget)); onClose?.() }
    catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }
  return { error, busy, onSubmit }
}

interface EditorProps {
  title: string
  submit?: string
  destructive?: boolean
  onClose: () => void
  save: (data: FormData) => Promise<void>
  children: ReactNode
}
export function Editor({ title, submit = '保存', destructive, onClose, save, children }: EditorProps) {
  const { error, busy, onSubmit } = useSave(save, onClose)
  const opener = useRef<HTMLElement | null>(null)
  const form = useRef<HTMLFormElement>(null)
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-backdrop">
        <Dialog.Content className="modal" aria-describedby={undefined} onOpenAutoFocus={event => {
          if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement
          if (matchMedia('(pointer: coarse)').matches) return
          const field = form.current?.querySelector<HTMLElement>('input:not([readonly]), select, textarea')
          if (field) { event.preventDefault(); field.focus() }
        }} onCloseAutoFocus={event => {
          if (opener.current?.isConnected) { event.preventDefault(); opener.current.focus() }
        }}>
          <form ref={form} onSubmit={onSubmit} aria-busy={busy}>
            <div className="modal-head">
              <Dialog.Title className="modal-title">{title}</Dialog.Title>
              <Dialog.Close disabled={busy} type="button" className="icon-btn" aria-label="关闭"><X /></Dialog.Close>
            </div>
            <div className="modal-scroll">
              <fieldset disabled={busy} className="modal-body">{children}</fieldset>
            </div>
            {error && <div className="error" role="alert">{error}</div>}
            <div className="modal-foot">
              <Dialog.Close type="button" className="btn btn-secondary" disabled={busy}>取消</Dialog.Close>
              <button type="submit" className={destructive ? 'btn btn-danger' : 'btn btn-primary'} disabled={busy}>
                {busy && <LoaderCircle className="spin" />}{busy ? '处理中…' : submit}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Overlay>
    </Dialog.Portal>
  </Dialog.Root>
}
