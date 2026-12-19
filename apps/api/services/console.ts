import { In, IsNull } from 'typeorm'
import { sessionDatabaseOwners, sessionDatabaseVersions, requireAgent, workerVersions, AgentEntity, ApiKeyEntity, CredentialEntity, RunEntity, VersionEntity } from '@dsh-cloud/platform-database'
import type { DatabaseAccess } from '@dsh-cloud/database-client'

export function listAgents(db: DatabaseAccess, workspaceId: string, id?: string) {
  return db.read(async m => {
    const agents = await m.getRepository(AgentEntity).find({
      where: { workspace_id: workspaceId, ...(id && { id }) }, order: { created_at: 'DESC' },
    })
    if (!agents.length) return []
    const ids = agents.map(a => a.id)
    const filter = { agent_id: In(ids) }
    const versions = await workerVersions(m, ids)
    const configured = await sessionDatabaseOwners(m, ids)
    const storageVersions = await sessionDatabaseVersions(m, [...configured])
    async function counts(entity: typeof VersionEntity | typeof ApiKeyEntity | typeof CredentialEntity) {
      const owner = entity === CredentialEntity ? 'owner_id' : 'agent_id'
      const query = m.createQueryBuilder(entity.options.name, 'r').select(`r.${owner}`, 'agent').addSelect('COUNT(*)', 'n')
      query.andWhere({ [owner]: In(ids) })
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
      const stats = runs.find(row => row.agent === id)
      return { id, name, description, activeVersionId, createdAt, versionCount: totals.get(id) ?? 0,
        status: active ? 'active' : totals.has(id) ? 'inactive' : 'empty',
        runs24h: Number(stats?.recent ?? 0), queuedRuns: Number(stats?.queued ?? 0), runningRuns: Number(stats?.running ?? 0),
        drainingVersionCount: versions.filter(v => v.agent_id === id && v.id !== activeVersionId).length,
        sessionDatabaseConfigured: configured.has(id), sessionDatabaseVersion: storageVersions.get(id) ?? null,
        credentialCount: credentials.get(id) ?? 0, apiKeyCount: keys.get(id) ?? 0 }
    })
  })
}

export function listVersions(db: DatabaseAccess, agentId: string, versionId?: string) {
  return db.read(async m => {
    const agent = await requireAgent(m, agentId)
    const workers = await workerVersions(m, agentId)
    const configured = (await sessionDatabaseOwners(m, agentId)).has(agentId)
    const rows = await m.getRepository(VersionEntity).find({
      where: versionId ? { agent_id: agentId, id: versionId } : { agent_id: agentId }, order: { created_at: 'DESC' },
      select: { id: true, status: true, base_version: true, summary: true, archive_size: true,
        archive_sha256: true, created_at: true, preflight_report: !!versionId },
    })
    return rows.map(row => {
      const isActive = row.id === agent.active_version_id
      const report = row.preflight_report ? JSON.parse(row.preflight_report) : null
      return { id: row.id, status: row.status, baseVersion: row.base_version, summary: row.summary, archiveSize: row.archive_size,
        archiveSha256: row.archive_sha256, createdAt: row.created_at, isActive,
        isDraining: !isActive && workers.some(w => w.id === row.id), canActivate: !isActive && row.status === 'ready' && configured,
        ...(versionId ? { preflightReport: report } : {}) }
    })
  })
}
