import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { LogOut, Mail, Pencil, UserMinus, UserPlus, Users } from 'lucide-react'
import { roles, type Member, type PendingInvite, type Role } from '@dsh-cloud/contracts'
import { platform, usePlatform, useWorkspace } from '../api'
import { Editor, Feedback, IconButton, PageHeader, field } from '../ui'
import './config.css'

export const roleNames = { owner: '所有者', member: '成员', viewer: '访客' }

function RoleSelect({ role = 'member' }: { role?: Role }) {
  return <>
    <label className="field">空间角色<select name="role" className="select" defaultValue={role}>
      {roles.map(role => <option key={role} value={role}>{roleNames[role]} · {role}</option>)}
    </select></label>
    <span className="field-hint">访客可查看配置和调试。成员还可管理 Agent、绑定资源和查看 API Key。所有者还可管理空间资源和成员。</span>
  </>
}

type Action = { type: 'invite' | 'leave' } | { type: 'role' | 'remove'; member: Member } | { type: 'revoke'; invitation: PendingInvite }

export function Members({ userId }: { userId: string }) {
  const { owner, name, path } = useWorkspace()
  const members = usePlatform<Member[]>(path + '/members')
  const invites = usePlatform<PendingInvite[]>(path + '/invitations', owner)
  const cache = useQueryClient()
  const [action, setAction] = useState<Action>()
  const close = () => setAction(undefined)
  async function save(route: string, method: string, body?: unknown) {
    await platform(path + route, method, body)
    await cache.invalidateQueries()
  }
  return <div className="page-container config-page">
    <PageHeader title="成员" subtitle={name + ' 的成员和角色'}>
      <div className="row">
        <button className="btn btn-secondary" onClick={() => setAction({ type: 'leave' })}><LogOut />退出空间</button>
        {owner && <button className="btn btn-primary" onClick={() => setAction({ type: 'invite' })}><UserPlus />邀请成员</button>}
      </div>
    </PageHeader>
    <div className="config-stack">
      <section className="panel">
        <div className="panel-header"><h2 className="panel-title"><Users size={17} />空间成员<span className="muted">{members.data?.length}</span></h2></div>
        {members.error || !members.data ? <Feedback error={members.error} /> : members.data.map(member =>
          <div className="kv-row" key={member.id}>
            <div className="kv-main"><strong>{member.displayName || member.username}{member.id === userId && '（我）'}</strong>
              <div className="kv-meta mono">@{member.username}</div></div>
            <span className={'pill ' + (member.role === 'owner' ? 'pill-accent' : 'pill-neutral')}>{roleNames[member.role]}</span>
            {owner && <div className="icon-actions">
              <IconButton label={'修改角色 ' + member.username} onClick={() => setAction({ type: 'role', member })}><Pencil /></IconButton>
              {userId !== member.id && <IconButton label={'移除 ' + member.username} className="is-danger" onClick={() => setAction({ type: 'remove', member })}><UserMinus /></IconButton>}
            </div>}
          </div>)}
      </section>
      {owner && <section className="panel">
        <div className="panel-header"><h2 className="panel-title"><Mail size={17} />待接受的邀请</h2></div>
        {invites.error || !invites.data ? <Feedback error={invites.error} /> : !invites.data.length ? <Feedback>暂无待接受的邀请。</Feedback> :
          invites.data.map(invitation => <div className="kv-row" key={invitation.id}>
            <div className="kv-main">@{invitation.username} · {roleNames[invitation.role]}</div>
            <button className="btn btn-sm btn-secondary" onClick={() => setAction({ type: 'revoke', invitation })}>撤销邀请</button>
          </div>)}
      </section>}
    </div>
    {action?.type === 'invite' && <Editor title="邀请成员" submit="发送邀请" onClose={close} save={form =>
      save('/invitations', 'POST', { username: field(form, 'username'), role: field(form, 'role') })}>
      <label className="field">对方的用户名<input className="input" name="username" required maxLength={32} placeholder="已注册的平台账号" /></label>
      <RoleSelect />
    </Editor>}
    {action?.type === 'role' && <Editor title={'修改 ' + action.member.username + ' 的角色'} onClose={close} save={form =>
      save('/members/' + action.member.id, 'PATCH', { role: field(form, 'role') })}><RoleSelect role={action.member.role} /></Editor>}
    {action?.type === 'remove' && <Editor title="移除成员" submit="移除" destructive onClose={close}
      save={() => save('/members/' + action.member.id, 'DELETE')}>移除后，{action.member.username} 将无法访问此工作空间。</Editor>}
    {action?.type === 'leave' && <Editor title="退出工作空间" submit="退出" destructive onClose={close}
      save={() => save('/leave', 'POST')}>退出「{name}」后，需由所有者重新邀请才能加入。</Editor>}
    {action?.type === 'revoke' && <Editor title="撤销邀请" submit="撤销" destructive onClose={close}
      save={() => save('/invitations/' + action.invitation.id, 'DELETE')}>确认撤销发给 {action.invitation.username} 的邀请？</Editor>}
  </div>
}
