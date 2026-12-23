import { createRequire } from 'node:module'
import { serverDriver } from '@dsh-cloud/database-client'

const require = createRequire(import.meta.url)

export const mysql = serverDriver('mysql', (server, { readonly, probe }) => ({
  connection: {
    // The handshake accepts an 8-bit collation ID. Column DDL uses utf8mb4_0900_bin (ID 309).
    ...server, driver: require('mysql2'), charset: 'utf8mb4_bin',
    ...(probe && { connectTimeout: 5000 }),
  },
  async initialize(runner, models) {
    const rows = await runner.query("SELECT GET_LOCK('dsh-cloud-schema', 30) AS acquired")
    if (Number(rows[0].acquired) !== 1) throw new Error('Timed out waiting for schema initialization')
    try { await models.initialize(runner) }
    finally { await runner.query("SELECT RELEASE_LOCK('dsh-cloud-schema')") }
  },
  async transaction(source, write, operation) {
    if (!readonly) return source.transaction(write ? 'READ COMMITTED' : 'REPEATABLE READ', operation)
    // SET TRANSACTION applies to the next BEGIN on this connection only.
    const runner = source.createQueryRunner()
    try {
      await runner.query('SET TRANSACTION READ ONLY')
      return await runner.manager.transaction('REPEATABLE READ', operation)
    } finally { await runner.release() }
  },
}))
