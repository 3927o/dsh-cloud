import { EntitySchema, type EntitySchemaColumnOptions } from 'typeorm'
import type { Role } from '@dsh-cloud/contracts'

const ref: EntitySchemaColumnOptions = { type: 'varchar', length: 128 }
const id = { ...ref, primary: true }
const role: EntitySchemaColumnOptions = { type: 'varchar', length: 16 }
const user = { target: 'User', columnNames: ['user_id'], referencedColumnNames: ['id'] }
export const workspaceKey = { target: 'Workspace', columnNames: ['workspace_id'], referencedColumnNames: ['id'] }

export interface UserRow { id: string; username: string; display_name: string | null; password_hash: string }
interface SessionRow { token_hash: string; user_id: string; expires_at: number }
interface WorkspaceRow { id: string; name: string }
interface MemberRow { workspace_id: string; user_id: string; role: Role }

export const UserEntity = new EntitySchema<UserRow>({ name: 'User', tableName: 'users', columns: {
  id, username: { ...ref, unique: true }, display_name: { ...ref, nullable: true }, password_hash: { type: 'text' },
} })
export const UserSessionEntity = new EntitySchema<SessionRow>({ name: 'UserSession', tableName: 'user_sessions', columns: {
  token_hash: id, user_id: ref, expires_at: { type: 'bigint' },
}, foreignKeys: [user], indices: [{ columns: ['user_id'] }] })
export const WorkspaceEntity = new EntitySchema<WorkspaceRow>({ name: 'Workspace', tableName: 'workspaces', columns: { id, name: ref } })
export const MemberEntity = new EntitySchema<MemberRow>({ name: 'Member', tableName: 'workspace_members', columns: {
  workspace_id: id, user_id: id, role,
}, foreignKeys: [workspaceKey, user], indices: [{ columns: ['user_id'] }] })
export const InvitationEntity = new EntitySchema<MemberRow & { id: string }>({ name: 'Invitation', tableName: 'workspace_invitations', columns: {
  id, workspace_id: ref, user_id: ref, role,
}, foreignKeys: [workspaceKey, user], uniques: [{ columns: ['workspace_id', 'user_id'] }], indices: [{ columns: ['user_id'] }] })

export const workspaceEntities = [UserEntity, UserSessionEntity, WorkspaceEntity, MemberEntity, InvitationEntity]
