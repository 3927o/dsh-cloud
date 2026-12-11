import { Table, TableColumn, type QueryRunner } from 'typeorm'
import { platformEntities, AgentEntity, VersionEntity, AgentSessionEntity } from '../business/platform-entities.ts'
import { RunEntity, RunEventEntity } from '../business/entities.ts'

/** Preserve v1 history under an inactive legacy Agent; interrupted v1 work cannot be replayed as v2. */
export async function migrateV2(runner: QueryRunner): Promise<void> {
  for (const entity of platformEntities) {
    await runner.createTable(Table.create(runner.connection.getMetadata(entity), runner.connection.driver), true)
  }
  const metadata = runner.connection.getMetadata(RunEntity)
  const table = (await runner.getTable('runs'))!
  for (const name of ['agent_id', 'agent_version_id', 'context', 'cancel_requested', 'started_at', 'finished_at']) {
    const created = Table.create(metadata, runner.connection.driver).findColumnByName(name)!
    // Identify historical rows without inventing an executable Profile for them.
    if (name === 'agent_id' || name === 'agent_version_id') created.default = "'legacy'"
    await runner.addColumn(table, created)
  }
  await runner.changeColumn('runs', 'request_id', new TableColumn({ ...table.findColumnByName('request_id')!, isNullable: true }))
  const now = Date.now()
  await runner.manager.getRepository(AgentEntity).insert({ id: 'legacy', name: 'Imported v1 history', active_version_id: null, created_at: now })
  await runner.manager.getRepository(VersionEntity).insert({ id: 'legacy', agent_id: 'legacy', base_version: '0.2.3-alpha.3', artifact_path: '', status: 'failed', databases: '{}',
    preflight_report: JSON.stringify({ ok: false, error: 'Historical v1 version; upload and activate a v2 Profile to continue sessions' }), created_at: now })
  const runs = await runner.manager.getRepository(RunEntity).find()
  for (const sessionId of new Set(runs.map(run => run.session_id))) {
    await runner.manager.getRepository(AgentSessionEntity).insert({ id: sessionId, agent_id: 'legacy', created_at: now })
  }
  const events = runner.manager.getRepository(RunEventEntity)
  for (const run of runs) {
    for (const event of await events.findBy({ run_id: run.id })) {
      const old = JSON.parse(event.data)
      const data = event.type === 'run.started' ? { runId: run.id, sessionId: run.session_id, agentVersionId: 'legacy' }
        : event.type === 'session.event' || event.type === 'assistant.stream' ? old.data : old
      await events.update({ run_id: run.id, sequence: event.sequence }, { data: JSON.stringify(data) })
    }
    const interrupted = run.status === 'queued' || run.status === 'running'
    if (interrupted) await events.insert({ run_id: run.id, sequence: run.event_sequence + 1, type: 'run.failed',
      data: JSON.stringify({ error: 'Interrupted by v2 migration' }), time: now })
    await runner.manager.getRepository(RunEntity).update({ id: run.id }, {
      active_session: null, owner_token: null, finished_at: now,
      ...(interrupted ? { status: 'failed', error: 'Interrupted by v2 migration', event_sequence: run.event_sequence + 1 } : {}),
    })
  }
}
