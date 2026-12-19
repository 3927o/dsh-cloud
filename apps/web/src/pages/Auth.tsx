import { useState } from 'react'
import { ArrowRight, CircleAlert, Eye, EyeOff, KeyRound, LoaderCircle, UserRound } from 'lucide-react'
import type { User } from '@dsh-cloud/contracts'
import { platform, setUser } from '../api'
import { Brand, field, IconButton, useSave } from '../ui'
import './connect.css'

export function Auth() {
  const [register, setRegister] = useState(false)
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
      <AuthForm key={String(register)} register={register} toggle={() => setRegister(!register)} />
    </div>
  </main>
}

function AuthForm({ register, toggle }: { register: boolean; toggle: () => void }) {
  const [show, setShow] = useState(false)
  const { busy, error, onSubmit } = useSave(async form => {
    const username = field(form, 'username')
    const displayName = field(form, 'displayName') || undefined
    setUser(await platform<User>(register ? '/auth/register' : '/auth/login', 'POST', {
      username, password: form.get('password'), displayName,
    }))
  })
  return <form className="connect-form" onSubmit={onSubmit} aria-busy={busy}>
    <h1>{register ? '注册账号' : '登录控制台'}</h1>
    <p>{register ? '注册后将为你创建一个工作空间。' : '使用平台账号进入工作空间。'}</p>
    <fieldset disabled={busy}>
      <label className="field">用户名
        <span className="input-wrap"><UserRound />
          <input className="input" name="username" required autoComplete="username" autoCapitalize="none" spellCheck={false}
            pattern="[A-Za-z0-9_\-]{3,32}" title="3～32 位字母、数字、下划线或连字符" placeholder={register ? '3～32 位字母、数字、_ 或 -' : '输入用户名'} />
        </span>
      </label>
      {register && <label className="field">显示名（可选）<input className="input" name="displayName" maxLength={128} autoComplete="nickname" /></label>}
      <div className="field">
        <label htmlFor="password">密码</label>
        <div className="input-wrap">
          <KeyRound />
          <input id="password" className="input" name="password" type={show ? 'text' : 'password'}
            autoComplete={register ? 'new-password' : 'current-password'} placeholder={register ? '8～128 位' : '输入密码'} required minLength={register ? 8 : 1} maxLength={128} />
          <IconButton label={show ? '隐藏密码' : '显示密码'} onClick={() => setShow(!show)}>{show ? <EyeOff /> : <Eye />}</IconButton>
        </div>
      </div>
      {error && <div className="error" role="alert"><CircleAlert size={16} />{error}</div>}
      <button type="submit" className="btn btn-primary">
        {busy ? <><LoaderCircle className="spin" />请稍候…</> : <>{register ? '注册并进入' : '登录'}<ArrowRight /></>}
      </button>
      <button type="button" className="btn btn-ghost" onClick={toggle}>{register ? '已有账号，去登录' : '还没有账号？注册'}</button>
    </fieldset>
  </form>
}
