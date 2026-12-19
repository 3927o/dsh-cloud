import type { FastifyInstance } from 'fastify'
import { roles, type Role } from '@dsh-cloud/contracts'
import type { ServerOptions } from '../server.ts'
import { acceptInvitation, changeMember, createWorkspace, incomingInvitations, invite, listMembers, listWorkspaces,
  removeInvitation, renameWorkspace, sentInvitations } from '../services/workspaces.ts'
import { username } from './auth.ts'

const nameBody = { type: 'object', required: ['name'], additionalProperties: false,
  properties: { name: { type: 'string', pattern: '\\S', maxLength: 128 } } }
const roleBody = { type: 'object', required: ['role'], additionalProperties: false, properties: { role: { enum: roles } } }
type Invitation = { Params: { invitationId: string } }
type Member = { Params: { userId: string } }

export function workspaceRoutes(server: FastifyInstance, { db }: ServerOptions) {
  server.get('/workspaces', request => listWorkspaces(db, request.identity.user.id))
  server.post<{ Body: { name: string } }>('/workspaces', { schema: { body: nameBody } },
    request => db.transaction(m => createWorkspace(m, request.identity.user.id, request.body.name)))
  server.patch<{ Body: { name: string } }>('/workspaces/:wid', { schema: { body: nameBody } }, async (request, reply) => {
    await renameWorkspace(db, request.workspaceId, request.body.name)
    return reply.code(204).send()
  })
  server.get('/workspaces/:wid/members', request => listMembers(db, request.workspaceId))
  server.patch<Member & { Body: { role: Role } }>('/workspaces/:wid/members/:userId', { schema: { body: roleBody } }, async (request, reply) => {
    await changeMember(db, request.workspaceId, request.identity.user.id, request.params.userId, request.body.role)
    return reply.code(204).send()
  })
  server.delete<Member>('/workspaces/:wid/members/:userId', async (request, reply) => {
    await changeMember(db, request.workspaceId, request.identity.user.id, request.params.userId)
    return reply.code(204).send()
  })
  server.post('/workspaces/:wid/leave', { config: { role: 'viewer' } }, async (request, reply) => {
    const { id } = request.identity.user
    await changeMember(db, request.workspaceId, id, id)
    return reply.code(204).send()
  })
  server.get('/workspaces/:wid/invitations', { config: { role: 'owner' } }, request => sentInvitations(db, request.workspaceId))
  server.post<{ Body: { username: string; role: Role } }>('/workspaces/:wid/invitations', {
    schema: { body: { ...roleBody, required: ['username', 'role'], properties: { ...roleBody.properties, username } } },
  }, request => invite(db, request.workspaceId, request.identity.user.id, request.body.username, request.body.role))
  server.delete<Invitation>('/workspaces/:wid/invitations/:invitationId', async (request, reply) => {
    await db.transaction(m => removeInvitation(m, { id: request.params.invitationId, workspace_id: request.workspaceId }))
    return reply.code(204).send()
  })

  server.get('/invitations', request => incomingInvitations(db, request.identity.user.id))
  server.post<Invitation>('/invitations/:invitationId/accept', async (request, reply) => {
    await acceptInvitation(db, request.params.invitationId, request.identity.user.id)
    return reply.code(204).send()
  })
  server.delete<Invitation>('/invitations/:invitationId', async (request, reply) => {
    await db.transaction(m => removeInvitation(m, { id: request.params.invitationId, user_id: request.identity.user.id }))
    return reply.code(204).send()
  })
}
