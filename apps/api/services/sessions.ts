import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { TraceHistory } from '@dsh-cloud/contracts'
import { missingSessionDatabase, requireSession, type CredentialRepository } from '@dsh-cloud/platform-database'
import { sessionModels, SessionRepository } from '@dsh-cloud/database/session'
import { DatabasePool } from '@dsh-cloud/database-client'
import { platformDrivers } from '@dsh-cloud/database/drivers'
import { databaseCredential, SESSION_CREDENTIAL } from '@dsh-cloud/platform'

export type SessionHistory = ReturnType<typeof sessionHistory>

export function sessionHistory(credentials: CredentialRepository) {
  const pool = new DatabasePool(platformDrivers, sessionModels)
  function resolve(agentId: string, sessionId: string) {
    return credentials.db.read(async m => {
      await requireSession(m, agentId, sessionId)
      const record = await credentials.get<CredentialRecord>(agentId, SESSION_CREDENTIAL, m)
      return record && databaseCredential(record)
    })
  }
  return {
    async events(agentId: string, sessionId: string, after: number, limit?: number) {
      const target = await resolve(agentId, sessionId)
      if (!target) throw missingSessionDatabase()
      return pool.use(target, db => db.read(tx => new SessionRepository(tx).eventsAfter(sessionId, after, limit)))
    },
    async trace(agentId: string, sessionId: string): Promise<TraceHistory> {
      const target = await resolve(agentId, sessionId)
      if (!target) return { state: 'not_configured', header: null, events: [] }
      try {
        // Trace must not initialize tables or wait indefinitely for an external database handshake.
        return await pool.use({ config: target.config, readonly: true, probe: true }, db => db.read<TraceHistory>(async tx => {
          const repo = new SessionRepository(tx)
          const row = await repo.find(sessionId)
          if (!row) return { state: 'empty', header: null, events: [] }
          const events = (await repo.events(sessionId)).map(record => JSON.parse(record.event))
          return { state: events.length ? 'ok' : 'empty', header: JSON.parse(row.header), events }
        }))
      } catch (error) {
        console.warn('[Trace] Session database unavailable', { agentId, sessionId, error: (error as Error).name })
        return { state: 'unavailable', header: null, events: [] }
      }
    },
    close: () => pool.close(),
  }
}
