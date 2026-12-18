import { requireSession, type CredentialRepository } from '@dsh-cloud/database'
import { sessionModels, SessionRepository } from '@dsh-cloud/database/session'
import { DatabasePool } from '@dsh-cloud/database-client'
import { platformDrivers } from '@dsh-cloud/database/drivers'
import { databaseCredential, SESSION_CREDENTIAL } from '@dsh-cloud/platform'

export function sessionHistory(credentials: CredentialRepository) {
  const pool = new DatabasePool(platformDrivers, sessionModels)
  return {
    async events(agentId: string, sessionId: string, after: number, limit?: number) {
      const target = await credentials.db.read(async m => {
        await requireSession(m, agentId, sessionId)
        return databaseCredential(await credentials.get(agentId, SESSION_CREDENTIAL, m))
      })
      return pool.use(target, db => db.read(tx => new SessionRepository(tx).eventsAfter(sessionId, after, limit)))
    },
    close: () => pool.close(),
  }
}
