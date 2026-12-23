import { createRequire } from 'node:module'
import { serverDriver } from '@dsh-cloud/database-client'

const require = createRequire(import.meta.url)

export const postgres = serverDriver('postgres', (server, { readonly, probe }) => ({
  connection: {
    ...server, driver: require('pg'),
    // PostgreSQL cancels slow statements. In pipeline mode pg also drops the socket on a client timeout.
    ...(probe && { connectTimeoutMS: 5000, extra: { statement_timeout: 5000, query_timeout: 5000, pipeline: true } }),
  },
  initialize: (runner, models) => runner.manager.transaction(async () => {
    await runner.query('SELECT pg_advisory_xact_lock(514004)')
    await models.initialize(runner)
  }),
  transaction: (source, write, operation) =>
    source.transaction(write ? 'READ COMMITTED' : 'REPEATABLE READ', async manager => {
      if (readonly) await manager.query('SET TRANSACTION READ ONLY')
      return operation(manager)
    }),
}))
