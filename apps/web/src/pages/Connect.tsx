import { useState } from 'react'
import { ArrowRight, CircleAlert, Eye, EyeOff, KeyRound, LoaderCircle, Server, ShieldCheck } from 'lucide-react'
import { Brand, IconButton, useSave } from '../ui'
import './connect.css'

export function ConnectionFields({ base, focusKey = false }: { base: string; focusKey?: boolean }) {
  const [show, setShow] = useState(false)
  return <>
    <div className="field">
      <label htmlFor="api-address">API 地址</label>
      <div className="input-wrap">
        <Server />
        <input type="url" id="api-address" className="input" name="base" required defaultValue={base}
          autoCapitalize="none" spellCheck={false} placeholder="https://api.example.com" />
      </div>
    </div>
    <div className="field">
      <label className="spread" htmlFor="admin-key">管理密钥<span className="mono muted">PLATFORM_ADMIN_KEY</span></label>
      <div className="input-wrap">
        <KeyRound />
        <input id="admin-key" className="input" name="key" type={show ? 'text' : 'password'} autoComplete="off"
          autoFocus={focusKey} autoCapitalize="none" spellCheck={false} placeholder="输入平台管理密钥" required />
        <IconButton label={show ? '隐藏管理密钥' : '显示管理密钥'} onClick={() => setShow(!show)}>
          {show ? <EyeOff /> : <Eye />}
        </IconButton>
      </div>
    </div>
  </>
}

export function Connect({ connect }: { connect: (data: FormData) => Promise<void> }) {
  const { busy, error, onSubmit } = useSave(connect)
  return <main className="connect-screen">
    <div className="connect-layout">
      <div className="connect-art">
        <img className="stack-art" src={new URL('./stack.svg', import.meta.url).href} alt="" />
        <Brand />
        <div className="connect-caption">
          <strong>Agent 运行平台</strong>
          <span>管理 Profile 版本、运行配置与在线调试</span>
        </div>
      </div>
      <form className="connect-form" onSubmit={onSubmit} aria-busy={busy}>
        <h1>连接控制台</h1>
        <p>请确认 API 地址可信，再输入管理密钥。</p>
        <fieldset disabled={busy}>
          <ConnectionFields base={location.origin} focusKey={matchMedia('(pointer: fine)').matches} />
          {error && <div className="error" role="alert"><CircleAlert size={16} />{error}</div>}
          <button type="submit" className="btn btn-primary">
            {busy ? <><LoaderCircle className="spin" />正在连接…</> : <>连接 <ArrowRight /></>}
          </button>
        </fieldset>
        <div className="key-privacy"><ShieldCheck size={16} />密钥仅保存在本页内存中，刷新后需重新输入。</div>
      </form>
    </div>
  </main>
}
