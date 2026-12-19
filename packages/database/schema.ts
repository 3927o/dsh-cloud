import { Table, TableForeignKey, type QueryRunner } from 'typeorm'

const versionTable = 'dsh_cloud_schema_versions'

export class SchemaConflictError extends Error {}

export async function initializeSchema(runner: QueryRunner, group: string, version: number) {
  const hasVersions = await runner.hasTable(versionTable)
  const marker = hasVersions && await runner.manager.createQueryBuilder()
    .select('version').from(versionTable, 'v').where('name = :name', { name: group }).getRawOne()
  if (marker) {
    if (Number(marker.version) !== version) throw new Error(`Unsupported ${group} schema version: ${marker.version}. Use a fresh database.`)
    return
  }
  // Without a marker, existing tables belong to the caller. Check every name before any DDL (MySQL auto-commits it).
  const { entityMetadatas: entities, driver } = runner.dataSource
  for (const entity of entities) {
    if (await runner.hasTable(entity.tablePath)) throw new SchemaConflictError(`目标库已存在同名表 ${entity.tableName}，请使用独立的数据库。`)
  }
  if (!hasVersions) await runner.createTable(new Table({ name: versionTable, columns: [
    { name: 'name', type: 'varchar', length: '32', isPrimary: true },
    { name: 'version', type: 'integer' },
  ] }))
  for (const entity of entities) {
    const table = Table.create(entity, driver)
    // NO PAD binary collation preserves case and trailing spaces in identifiers.
    if (runner.dataSource.options.type === 'mysql') {
      for (const column of table.columns) if (['varchar', 'text', 'longtext'].includes(column.type)) column.collation = 'utf8mb4_0900_bin'
    }
    await runner.createTable(table)
  }
  for (const entity of entities) {
    const keys = entity.foreignKeys.map(key => TableForeignKey.create(key, driver))
    if (keys.length) await runner.createForeignKeys(entity.tablePath, keys)
  }
  await runner.manager.createQueryBuilder().insert().into(versionTable).values({ name: group, version }).execute()
}
