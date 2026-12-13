import { Table, type QueryRunner } from 'typeorm'
import { AgentEntity, VersionEntity, ApiKeyEntity } from '../platform/platform-entities.ts'

export async function migrateV3(runner: QueryRunner): Promise<void> {
  // v1 经 migrateV2 升级时，平台表已经按最新实体创建。
  for (const entity of [AgentEntity, VersionEntity, ApiKeyEntity]) {
    const metadata = runner.connection.getMetadata(entity)
    const current = (await runner.getTable(metadata.tablePath))!
    const missing = Table.create(metadata, runner.connection.driver).columns.filter(column => !current.findColumnByName(column.name))
    if (missing.length) await runner.addColumns(current, missing)
  }
}
