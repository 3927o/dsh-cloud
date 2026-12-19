import type { QueryRunner } from 'typeorm'
import { DEFAULT_MODEL, MODEL_REF_PREFIX, PROVIDER_SCOPE } from '@dsh-cloud/platform'
import { CredentialEntity } from '../platform/platform-entities.ts'

export async function addRunModel(runner: QueryRunner) {
  // Native ADD COLUMN preserves SQLite foreign keys to existing runs, including their events.
  if (await runner.hasTable('runs') && !await runner.hasColumn('runs', 'model')) {
    await runner.query('ALTER TABLE runs ADD COLUMN model TEXT NULL')
  }
}

export async function migrateV7(runner: QueryRunner) {
  const conflict = await runner.manager.createQueryBuilder(CredentialEntity, 'c')
    .where('c.key = :key OR c.key LIKE :scope OR SUBSTR(c.key, 1, :length) = :prefix', {
      key: DEFAULT_MODEL, scope: PROVIDER_SCOPE + '/%', prefix: MODEL_REF_PREFIX, length: MODEL_REF_PREFIX.length,
    }).getExists()
  if (conflict) throw new Error('Model credential namespace already in use. Rename conflicting Profile credentials before upgrading.')
  await addRunModel(runner)
}
