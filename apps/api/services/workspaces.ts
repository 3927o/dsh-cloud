import { randomUUID } from 'node:crypto'
import { roles, type Invitation, type Member, type PendingInvite, type Role, type Workspace } from '@dsh-cloud/contracts'
import type { DatabaseAccess, EntityManager } from '@dsh-cloud/database-client'
import { duplicate, InvitationEntity, MemberEntity, UserEntity, WorkspaceEntity } from '@dsh-cloud/platform-database'
import { PlatformError } from '@dsh-cloud/platform'

export async function createWorkspace(m: EntityManager, userId: string, name: string): Promise<Workspace> {
  const id = randomUUID()
  await m.getRepository(WorkspaceEntity).insert({ id, name: name.trim() })
  await m.getRepository(MemberEntity).insert({ user_id: userId, workspace_id: id, role: 'owner' })
  return { id, name: name.trim(), role: 'owner' }
}

export function listWorkspaces(db: DatabaseAccess, userId: string) {
  return db.read(m => m.createQueryBuilder(MemberEntity, 'member')
    .innerJoin(WorkspaceEntity.options.name, 'w', 'w.id = member.workspace_id')
    .select('w.id', 'id').addSelect('w.name', 'name').addSelect('member.role', 'role')
    .where({ user_id: userId }).orderBy('w.name').addOrderBy('w.id').getRawMany<Workspace>())
}

export async function requireRole(m: EntityManager, workspaceId: string, userId: string, minimum: Role) {
  const member = await m.getRepository(MemberEntity).findOneBy({ workspace_id: workspaceId, user_id: userId })
  if (!member) throw new PlatformError(404, '资源不存在。')
  if (roles.indexOf(member.role) < roles.indexOf(minimum)) throw new PlatformError(403, '当前角色无权执行此操作。')
  return member.role
}

export function listMembers(db: DatabaseAccess, workspaceId: string) {
  return db.read(m => m.createQueryBuilder(MemberEntity, 'member')
    .innerJoin(UserEntity.options.name, 'u', 'u.id = member.user_id')
    .select('u.id', 'id').addSelect('u.username', 'username').addSelect('u.display_name', 'displayName').addSelect('member.role', 'role')
    .where({ workspace_id: workspaceId }).orderBy('u.username').getRawMany<Member>())
}

async function lockWorkspace(m: EntityManager, id: string) {
  await m.getRepository(WorkspaceEntity).findOneOrFail({ where: { id }, lock: { mode: 'pessimistic_write' } })
}

export function renameWorkspace(db: DatabaseAccess, id: string, name: string) {
  return db.transaction(m => m.getRepository(WorkspaceEntity).update({ id }, { name: name.trim() }))
}

export function changeMember(db: DatabaseAccess, workspaceId: string, actorId: string, userId: string, role?: Role) {
  return db.transaction(async m => {
    await lockWorkspace(m, workspaceId)
    // The actor may have lost ownership while waiting for another member change.
    await requireRole(m, workspaceId, actorId, actorId === userId && !role ? 'viewer' : 'owner')
    const members = m.getRepository(MemberEntity)
    const where = { workspace_id: workspaceId, user_id: userId }
    const current = await members.findOneBy(where)
    if (!current) throw new PlatformError(404, '成员不存在。')
    if (current.role === 'owner' && role !== 'owner' && await members.countBy({ workspace_id: workspaceId, role: 'owner' }) === 1) {
      throw new PlatformError(409, '工作空间至少需要一名 owner，请先指定其他所有者。')
    }
    if (role) await members.update(where, { role })
    else await members.delete(where)
  })
}

export function incomingInvitations(db: DatabaseAccess, userId: string) {
  return db.read(m => m.createQueryBuilder(InvitationEntity, 'i').innerJoin(WorkspaceEntity.options.name, 'w', 'w.id = i.workspace_id')
    .select('i.id', 'id').addSelect('w.id', 'workspaceId').addSelect('w.name', 'workspaceName').addSelect('i.role', 'role')
    .where({ user_id: userId }).orderBy('w.name').getRawMany<Invitation>())
}

export function sentInvitations(db: DatabaseAccess, workspaceId: string) {
  return db.read(m => m.createQueryBuilder(InvitationEntity, 'i').innerJoin(UserEntity.options.name, 'u', 'u.id = i.user_id')
    .select('i.id', 'id').addSelect('u.username', 'username').addSelect('i.role', 'role')
    .where({ workspace_id: workspaceId }).orderBy('u.username').getRawMany<PendingInvite>())
}

export function invite(db: DatabaseAccess, workspaceId: string, actorId: string, username: string, role: Role) {
  return db.transaction(async m => {
    await lockWorkspace(m, workspaceId)
    await requireRole(m, workspaceId, actorId, 'owner')
    const user = await m.getRepository(UserEntity).findOne({ where: { username: username.toLowerCase() }, select: { id: true } })
    if (!user) throw new PlatformError(404, '找不到该用户。')
    const target = { workspace_id: workspaceId, user_id: user.id }
    if (await m.getRepository(MemberEntity).existsBy(target)) throw new PlatformError(409, '该用户已是空间成员。')
    const id = randomUUID()
    try { await m.getRepository(InvitationEntity).insert({ ...target, role, id }) }
    catch (error) { duplicate(error, '该用户已有待处理的邀请。') }
    return { id }
  })
}

const missingInvite = () => new PlatformError(404, '邀请不存在或已处理。')

export async function removeInvitation(m: EntityManager, where: { id: string } & ({ user_id: string } | { workspace_id: string })) {
  if (!(await m.getRepository(InvitationEntity).delete(where)).affected) throw missingInvite()
}

export function acceptInvitation(db: DatabaseAccess, id: string, userId: string) {
  return db.transaction(async m => {
    const where = { id, user_id: userId }
    const invitation = await m.getRepository(InvitationEntity).findOneBy(where)
    if (!invitation) throw missingInvite()
    const { workspace_id, user_id, role } = invitation
    await lockWorkspace(m, workspace_id)
    await removeInvitation(m, where)
    await m.getRepository(MemberEntity).insert({ workspace_id, user_id, role })
  })
}
