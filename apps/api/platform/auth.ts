import type { FastifyInstance, FastifyReply } from 'fastify'
import type { ServerOptions } from '../server.ts'
import { changePassword, login, logout, register, sessionSeconds, type Login, type Registration } from '../services/auth.ts'

export const username = { type: 'string', pattern: '^[A-Za-z0-9_-]{3,32}$' }
const password = { type: 'string', minLength: 8, maxLength: 128 }
const loginBody = { type: 'object', required: ['username', 'password'], additionalProperties: false,
  properties: { username: { type: 'string' }, password: { type: 'string' } } }

export function authRoutes(server: FastifyInstance, { db, cookieSecure }: ServerOptions) {
  function cookie(reply: FastifyReply, token: string) {
    reply.header('Set-Cookie', `dsh_session=${token}; Path=/platform; HttpOnly; SameSite=Lax; Max-Age=${token ? sessionSeconds : 0}${cookieSecure ? '; Secure' : ''}`)
  }

  server.post<{ Body: Registration }>('/auth/register', { config: { public: true }, schema: { body: {
    ...loginBody, properties: { username, password, displayName: { type: 'string', maxLength: 128 } },
  } } }, async (request, reply) => {
    const session = await register(db, request.body)
    cookie(reply, session.token)
    return session.user
  })
  server.post<{ Body: Login }>('/auth/login', { config: { public: true }, schema: { body: loginBody } }, async (request, reply) => {
    const session = await login(db, request.body)
    cookie(reply, session.token)
    return session.user
  })
  server.get('/auth/me', async request => request.identity.user)
  server.post('/auth/logout', async (request, reply) => {
    await logout(db, request.identity)
    cookie(reply, '')
    return reply.code(204).send()
  })
  server.put<{ Body: { oldPassword: string; newPassword: string } }>('/auth/password', { schema: { body: {
    type: 'object', required: ['oldPassword', 'newPassword'], additionalProperties: false,
    properties: { oldPassword: { type: 'string' }, newPassword: password },
  } } }, async (request, reply) => {
    await changePassword(db, request.identity, request.body.oldPassword, request.body.newPassword)
    return reply.code(204).send()
  })
}
