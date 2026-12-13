import { IsNull } from 'typeorm'
import { requireAgent, workerVersions, AgentEntity, ApiKeyEntity, CredentialEntity, RunEntity, VersionEntity } from '@dsh-cloud/database'
import type { DatabaseSlots } from '@dsh-cloud/profile-base'
import type { DatabaseAccess } from '@dsh-cloud/database-client'
import { boundSlots } from './databases.ts'

export function listAgents(db: DatabaseAccess, id?: string) {
  return db.read(async m => {
    const agents = id ? [await requireAgent(m, id)] : await m.getRepository(AgentEntity).find({ order: { created_at: 'DESC' } })
    const filter = id ? { agent_id: id } : {}
    const versions = await workerVersions(m, id)
    const bindings = await boundSlots(m, id)
    async function counts(entity: typeof VersionEntity | typeof ApiKeyEntity | typeof CredentialEntity) {
      const owner = entity === CredentialEntity ? 'owner_id' : 'agent_id'
      const query = m.createQueryBuilder(entity.options.name, 'r').select(`r.${owner}`, 'agent').addSelect('COUNT(*)', 'n')
      if (id) query.andWhere({ [owner]: id })
      if (entity === ApiKeyEntity) query.andWhere({ revoked_at: IsNull() })
      if (entity === CredentialEntity) query.andWhere({ kind: 'secret' })
      const rows = await query.groupBy(`r.${owner}`).getRawMany()
      return new Map(rows.map(row => [row.agent, Number(row.n)]))
    }
    const totals = await counts(VersionEntity)
    const keys = await counts(ApiKeyEntity)
    const credentials = await counts(CredentialEntity)
    const runs = await m.createQueryBuilder(RunEntity, 'r').select('r.agent_id', 'agent')
      .addSelect('SUM(CASE WHEN r.created_at >= :since THEN 1 ELSE 0 END)', 'recent')
      .addSelect("SUM(CASE WHEN r.status = 'queued' THEN 1 ELSE 0 END)", 'queued')
      .addSelect("SUM(CASE WHEN r.status = 'running' THEN 1 ELSE 0 END)", 'running')
      .where(filter).andWhere("(r.created_at >= :since OR r.status IN ('queued','running'))", { since: Date.now() - 86400000 })
      .groupBy('r.agent_id').getRawMany()
    return agents.map(({ id, name, description, active_version_id: activeVersionId, created_at: createdAt }) => {
      const active = versions.find(v => v.id === activeVersionId)
      const slots = Object.keys(JSON.parse(active?.databases ?? '{}'))
      const stats = runs.find(row => row.agent === id)
      return { id, name, description, activeVersionId, createdAt, versionCount: totals.get(id) ?? 0,
        status: active ? 'active' : totals.has(id) ? 'inactive' : 'empty',
        runs24h: Number(stats?.recent ?? 0), queuedRuns: Number(stats?.queued ?? 0), runningRuns: Number(stats?.running ?? 0),
        drainingVersionCount: versions.filter(v => v.agent_id === id && v.id !== activeVersionId).length,
        declaredSlots: slots.length, boundSlots: bindings.filter(b => b.agent_id === id && slots.includes(b.slot)).length,
        credentialCount: credentials.get(id) ?? 0, apiKeyCount: keys.get(id) ?? 0 }
    })
  })
}

export function listVersions(db: DatabaseAccess, agentId: string, versionId?: string) {
  return db.read(async m => {
    const agent = await requireAgent(m, agentId)
    const workers = await workerVersions(m, agentId)
    const bound = await boundSlots(m, agentId)
    const rows = await m.getRepository(VersionEntity).find({
      where: versionId ? { agent_id: agentId, id: versionId } : { agent_id: agentId }, order: { created_at: 'DESC' },
      select: { id: true, status: true, base_version: true, summary: true, archive_size: true,
        archive_sha256: true, created_at: true, databases: true, preflight_report: !!versionId },
    })
    return rows.map(row => {
      const databases: DatabaseSlots = JSON.parse(row.databases)
      const missingSlots = Object.keys(databases).filter(slot => !bound.some(b => b.slot === slot))
      const isActive = row.id === agent.active_version_id
      const report = row.preflight_report ? JSON.parse(row.preflight_report) : null
      return { id: row.id, status: row.status, baseVersion: row.base_version, summary: row.summary, archiveSize: row.archive_size,
        archiveSha256: row.archive_sha256, createdAt: row.created_at, databases, isActive, missingSlots,
        isDraining: !isActive && workers.some(w => w.id === row.id), canActivate: !isActive && row.status === 'ready' && !missingSlots.length,
        ...(versionId ? { preflightReport: report ? { checks: [], ...report } : null } : {}) }
    })
  })
}
