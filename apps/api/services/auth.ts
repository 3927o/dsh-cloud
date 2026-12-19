import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { MoreThan, Not } from 'typeorm'
import type { User } from '@dsh-cloud/contracts'
import type { DatabaseAccess, EntityManager } from '@dsh-cloud/database-client'
import { duplicate, UserEntity, UserSessionEntity, type UserRow } from '@dsh-cloud/platform-database'
import { PlatformError } from '@dsh-cloud/platform'
import { createWorkspace } from './workspaces.ts'

const derive = promisify<string, string, number, Buffer>(scrypt)
export const sessionSeconds = 7 * 24 * 60 * 60
const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const expired = () => new PlatformError(401, '请重新登录。')
const invalidLogin = () => new PlatformError(401, '用户名或密码错误')
export interface Login { username: string; password: string }
export interface Registration extends Login { displayName?: string }
export interface Identity { user: User; sessionHash: string }

async function passwordHash(password: string) {
  const salt = randomBytes(16).toString('hex')
  return salt + ':' + (await derive(password, salt, 64)).toString('hex')
}

async function matches(password: string, hash?: string) {
  // Unknown accounts take the same password derivation path.
  const [salt, expected] = hash?.split(':') ?? ['0'.repeat(32), '0'.repeat(128)]
  return timingSafeEqual(await derive(password, salt, 64), Buffer.from(expected, 'hex'))
}

async function issue(m: EntityManager, { id, username, display_name }: UserRow) {
  const token = randomBytes(32).toString('base64url')
  await m.getRepository(UserSessionEntity).insert({ token_hash: digest(token), user_id: id, expires_at: Date.now() + sessionSeconds * 1000 })
  return { token, user: { id, username, displayName: display_name } }
}

export async function register(db: DatabaseAccess, input: Registration) {
  const username = input.username.toLowerCase()
  const user = { id: randomUUID(), username, display_name: input.displayName?.trim() || null, password_hash: await passwordHash(input.password) }
  return db.transaction(async m => {
    try { await m.getRepository(UserEntity).insert(user) }
    catch (error) { duplicate(error, '用户名已被使用。') }
    await createWorkspace(m, user.id, username + ' 的工作空间')
    return issue(m, user)
  })
}

async function lockUser(m: EntityManager, user: UserRow) {
  const current = await m.getRepository(UserEntity).findOneOrFail({ where: { id: user.id }, lock: { mode: 'pessimistic_write' } })
  return current.password_hash === user.password_hash
}

export async function login(db: DatabaseAccess, { username, password }: Login) {
  const user = await db.read(m => m.getRepository(UserEntity).findOneBy({ username: username.toLowerCase() }))
  if (!await matches(password, user?.password_hash) || !user) throw invalidLogin()
  return db.transaction(async m => {
    // Serialize with password changes without holding a database connection during scrypt.
    if (!await lockUser(m, user)) throw invalidLogin()
    return issue(m, user)
  })
}

export async function authenticate(db: DatabaseAccess, token?: string): Promise<Identity> {
  if (!token) throw expired()
  const sessionHash = digest(token)
  const user = await db.read(m => m.createQueryBuilder(UserSessionEntity, 's')
    .innerJoin(UserEntity.options.name, 'u', 'u.id = s.user_id')
    .select('u.id', 'id').addSelect('u.username', 'username').addSelect('u.display_name', 'displayName')
    .where({ token_hash: sessionHash, expires_at: MoreThan(Date.now()) }).getRawOne<User>())
  if (!user) throw expired()
  return { user, sessionHash }
}

export function logout(db: DatabaseAccess, identity: Identity) {
  return db.transaction(m => m.getRepository(UserSessionEntity).delete({ token_hash: identity.sessionHash }))
}

export async function changePassword(db: DatabaseAccess, { user, sessionHash }: Identity, oldPassword: string, newPassword: string) {
  const row = await db.read(m => m.getRepository(UserEntity).findOneByOrFail({ id: user.id }))
  if (!await matches(oldPassword, row.password_hash)) throw new PlatformError(400, '原密码错误。')
  const hash = await passwordHash(newPassword)
  await db.transaction(async m => {
    const sessions = m.getRepository(UserSessionEntity)
    if (!await lockUser(m, row) || !await sessions.existsBy({ token_hash: sessionHash, expires_at: MoreThan(Date.now()) })) throw expired()
    await m.getRepository(UserEntity).update({ id: user.id }, { password_hash: hash })
    await sessions.delete({ user_id: user.id, token_hash: Not(sessionHash) })
  })
}
