import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { Building2, Check, ChevronDown, CircleUserRound, KeyRound, LogOut, Mail, Pencil, Plus } from 'lucide-react'
import type { Invitation, User, Workspace } from '@dsh-cloud/contracts'
import { platform, setUser, usePlatform, useWorkspace } from './api'
import { Brand, Editor, EmptyState, Feedback, field } from './ui'
import { roleNames } from './pages/Members'

export function WorkspaceMenu({ spaces }: { spaces: Workspace[] }) {
  const workspace = useWorkspace()
  const [action, setAction] = useState<'new' | 'rename'>()
  const navigate = useNavigate()
  return <>
    <Dropdown.Root>
      <Dropdown.Trigger className="agent-switcher-btn" aria-label={'切换工作空间，当前为 ' + workspace.name}>
        <Building2 size={18} /><span className="truncate">{workspace.name}</span><ChevronDown size={15} />
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content className="agent-dropdown" align="start" sideOffset={6} collisionPadding={10}>
          <Dropdown.Label className="dropdown-label">工作空间</Dropdown.Label>
          {spaces.map(s => <Dropdown.Item key={s.id} className={'dropdown-item' + (workspace.id === s.id ? ' is-selected' : '')}
            onSelect={() => navigate('/' + s.id + '/agents')}>
            <span className="truncate">{s.name}</span>{workspace.id === s.id && <Check size={15} />}<span className="mono muted">{roleNames[s.role]}</span>
          </Dropdown.Item>)}
          <Dropdown.Separator className="menu-divider" />
          {workspace.owner && <Dropdown.Item className="dropdown-item" onSelect={() => setAction('rename')}><Pencil size={16} />重命名当前空间</Dropdown.Item>}
          <Dropdown.Item className="dropdown-item" onSelect={() => setAction('new')}><Plus size={16} />新建工作空间</Dropdown.Item>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
    {action && <WorkspaceEditor current={action === 'rename' ? workspace : undefined} close={() => setAction(undefined)} />}
  </>
}

export function NoWorkspace({ user }: { user: User }) {
  const [creating, setCreating] = useState(false)
  return <main className="page-container">
    <header className="spread"><Brand /><div className="topbar-right"><Account user={user} /></div></header>
    <EmptyState icon={Building2} title="尚未加入工作空间" hint="可新建工作空间，或在右上角接受邀请。">
      <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus />新建工作空间</button>
    </EmptyState>
    {creating && <WorkspaceEditor close={() => setCreating(false)} />}
  </main>
}

function WorkspaceEditor({ current, close }: { current?: Workspace; close: () => void }) {
  const cache = useQueryClient()
  const navigate = useNavigate()
  return <Editor title={current ? '重命名工作空间' : '新建工作空间'} onClose={close} save={async form => {
    const name = field(form, 'name')
    const created = current ? await platform('/workspaces/' + current.id, 'PATCH', { name }) :
      await platform<Workspace>('/workspaces', 'POST', { name })
    await cache.invalidateQueries({ queryKey: ['/workspaces'] })
    if (created) navigate('/' + created.id + '/agents')
  }}>
    <label className="field">空间名称<input className="input" name="name" required maxLength={128} defaultValue={current?.name} /></label>
  </Editor>
}

export function Account({ user }: { user: User }) {
  const [password, setPassword] = useState(false)
  const cache = useQueryClient()
  const navigate = useNavigate()
  const invitations = usePlatform<Invitation[]>('/invitations')
  const respond = useMutation({
    mutationFn: ({ id, accept }: { id: string; accept: boolean }) =>
      platform('/invitations/' + id + (accept ? '/accept' : ''), accept ? 'POST' : 'DELETE'),
    onSuccess: async (_, { id, accept }) => {
      const invite = invitations.data?.find(i => i.id === id)
      await cache.invalidateQueries()
      if (accept && invite) navigate('/' + invite.workspaceId + '/agents')
    },
  })
  const logout = useMutation({ mutationFn: () => platform('/auth/logout', 'POST'), onSuccess: () => setUser(null) })
  const count = invitations.data?.length ?? 0
  return <>
    <Dropdown.Root>
      <Dropdown.Trigger className="icon-btn inbox" aria-label={`站内邀请，${count} 条待处理`} title="站内邀请">
        <Mail />{count > 0 && <span>{count}</span>}
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content className="agent-dropdown" align="end" sideOffset={6} collisionPadding={10}>
          <Dropdown.Label className="dropdown-label">站内邀请</Dropdown.Label>
          {invitations.error || !invitations.data ? <Feedback error={invitations.error} /> : !count ? <Feedback>暂无待处理邀请。</Feedback> :
            invitations.data.map(i => <div key={i.id} className="invitation">
              <strong>{i.workspaceName}</strong><div className="spread">
                <span className="muted">{roleNames[i.role]}</span>
                <div className="row">{[false, true].map(accept => <Dropdown.Item key={String(accept)} disabled={respond.isPending}
                  className={'btn btn-sm ' + (accept ? 'btn-primary' : 'btn-secondary')} onSelect={event => {
                    event.preventDefault()
                    respond.mutate({ id: i.id, accept })
                  }}>{accept ? '接受' : '拒绝'}</Dropdown.Item>)}</div>
              </div>
            </div>)}
          {respond.error && <Feedback error={respond.error} />}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
    <Dropdown.Root>
      <Dropdown.Trigger className="btn btn-ghost endpoint" aria-label={'账号菜单 ' + user.username}>
        <CircleUserRound /><span className="truncate">{user.displayName || user.username}</span><ChevronDown />
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content className="agent-dropdown account-menu" align="end" sideOffset={6} collisionPadding={10}>
          <Dropdown.Label className="dropdown-label">@{user.username}</Dropdown.Label>
          <Dropdown.Item className="dropdown-item" onSelect={() => setPassword(true)}><KeyRound size={16} />修改密码</Dropdown.Item>
          <Dropdown.Item className="dropdown-item" disabled={logout.isPending} onSelect={e => { e.preventDefault(); logout.mutate() }}>
            <LogOut size={16} />退出登录
          </Dropdown.Item>
          {logout.error && <Feedback error={logout.error} />}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
    {password && <Editor title="修改密码" onClose={() => setPassword(false)} save={form =>
      platform('/auth/password', 'PUT', { oldPassword: form.get('old'), newPassword: form.get('new') })}>
      <label className="field">原密码<input className="input" name="old" type="password" required autoComplete="current-password" /></label>
      <label className="field">新密码<input className="input" name="new" type="password" required minLength={8} maxLength={128} autoComplete="new-password" placeholder="8～128 位" /></label>
      <span className="field-hint">保存后，其他设备和浏览器将退出登录。</span>
    </Editor>}
  </>
}
