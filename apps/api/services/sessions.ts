import { requireSession, type CredentialRepository } from '@dsh-cloud/database'
import { sessionModels, SessionRepository } from '@dsh-cloud/database/session'
import { createDatabase, type DatabaseClient, type EntityManager } from '@dsh-cloud/database-client'
import { databaseCredential, SESSION_CREDENTIAL } from '@dsh-cloud/platform'

export function sessionHistory(credentials: CredentialRepository) {
  // Agents with the same connection settings share a pool within this API process.
  const pools = new Map<string, Promise<DatabaseClient<EntityManager>>>()
  return {
    async events(agentId: string, sessionId: string, after: number, limit?: number) {
      const { config, readonly } = await credentials.db.read(async m => {
        await requireSession(m, agentId, sessionId)
        return databaseCredential(await credentials.get(agentId, SESSION_CREDENTIAL, m))
      })
      const key = JSON.stringify([config, readonly])
      let pool = pools.get(key)
      if (!pool) {
        pool = createDatabase(config, { models: sessionModels(config), readonly })
        pools.set(key, pool)
        pool.catch(() => pools.delete(key))
      }
      return (await pool).read(m => new SessionRepository(m).eventsAfter(sessionId, after, limit))
    },
    async close() {
      await Promise.all(Array.from(pools.values(), async pool => (await pool).close()))
    },
  }
}
