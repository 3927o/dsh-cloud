import type { DatabaseQuery } from '@dsh-cloud/database-client'
import type { SessionRow, WriterRow, EventRow } from './entities.ts'

export class SessionRepository {
  private readonly tx: DatabaseQuery
  constructor(tx: DatabaseQuery) { this.tx = tx }

  // Only the fixed SQL statements below use ? as a positional placeholder.
  private sql(statement: string) {
    let n = 0
    return this.tx.type === 'postgres' ? statement.replaceAll('?', () => '$' + ++n) : statement
  }

  async find(id: string): Promise<SessionRow | undefined> {
    const rows = await this.tx.query<SessionRow>(this.sql('SELECT * FROM sessions WHERE id = ?'), [id])
    return rows[0]
  }

  async list(ids: string[]) {
    const rows: SessionRow[] = []
    for (let i = 0; i < ids.length; i += 500) {
      const batch = ids.slice(i, i + 500)
      const sql = this.sql(`SELECT * FROM sessions WHERE id IN (${batch.map(() => '?').join(', ')})`)
      rows.push(...await this.tx.query<SessionRow>(sql, batch))
    }
    return rows
  }

  async insert(row: SessionRow) {
    await this.tx.execute(this.sql(
      'INSERT INTO sessions (id, header, inherited_event_count, event_count, generation, lock_version) VALUES (?, ?, ?, ?, ?, ?)'
    ), [row.id, row.header, row.inherited_event_count, row.event_count, row.generation, row.lock_version])
  }

  async lock(id: string) {
    return await this.tx.execute(this.sql('UPDATE sessions SET lock_version = lock_version + 1 WHERE id = ?'), [id]) === 1
  }

  async writer(id: string): Promise<WriterRow | undefined> {
    const [row] = await this.tx.query<WriterRow>(this.sql('SELECT * FROM session_writers WHERE session_id = ?'), [id])
    return row && { ...row, expires_at: Number(row.expires_at) }
  }

  // The caller holds the session row lock throughout the ownership check and claim.
  async claim(writer: WriterRow, replace: boolean) {
    const sql = replace
      ? 'UPDATE session_writers SET token = ?, hostname = ?, pid = ?, expires_at = ? WHERE session_id = ?'
      : 'INSERT INTO session_writers (token, hostname, pid, expires_at, session_id) VALUES (?, ?, ?, ?, ?)'
    await this.tx.execute(this.sql(sql), [writer.token, writer.hostname, writer.pid, writer.expires_at, writer.session_id])
  }

  async renew(id: string, token: string, now: number, expiresAt: number) {
    const sql = this.sql('UPDATE session_writers SET expires_at = ? WHERE session_id = ? AND token = ? AND expires_at > ?')
    return await this.tx.execute(sql, [expiresAt, id, token, now]) === 1
  }

  async release(id: string, token: string) {
    await this.tx.execute(this.sql('DELETE FROM session_writers WHERE session_id = ? AND token = ?'), [id, token])
  }

  events(id: string) {
    return this.tx.query<EventRow>(this.sql('SELECT * FROM session_events WHERE session_id = ? ORDER BY seq'), [id])
  }

  eventsAfter(id: string, after: number, limit = 200) {
    const sql = this.sql('SELECT * FROM session_events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?')
    return this.tx.query<EventRow>(sql, [id, after, limit])
  }

  async append(id: string, events: Pick<EventRow, 'seq' | 'event'>[], count: number) {
    for (let offset = 0; offset < events.length; offset += 100) {
      const batch = events.slice(offset, offset + 100)
      const values = batch.map(() => '(?, ?, ?)').join(', ')
      await this.tx.execute(this.sql(`INSERT INTO session_events (session_id, seq, event) VALUES ${values}`),
        batch.flatMap(row => [id, row.seq, row.event]))
    }
    await this.tx.execute(this.sql('UPDATE sessions SET event_count = ? WHERE id = ?'), [count, id])
  }
}
