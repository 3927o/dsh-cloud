export const roles = ['viewer', 'member', 'owner'] as const
export type Role = typeof roles[number]
export interface User { id: string; username: string; displayName: string | null }
export interface Workspace { id: string; name: string; role: Role }
export interface Member extends User { role: Role }
export interface Invitation { id: string; workspaceId: string; workspaceName: string; role: Role }
export interface PendingInvite { id: string; username: string; role: Role }
