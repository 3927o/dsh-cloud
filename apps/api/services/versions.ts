import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { extract } from 'tar'
import { AgentEntity, VersionEntity, lockAgent, requireAgent, requireSessionDatabase, type VersionRow } from '@dsh-cloud/platform-database'
import type { DatabaseAccess } from '@dsh-cloud/database-client'
import { PlatformError } from '@dsh-cloud/platform'
import { BASE_VERSION, auditProfile, type ProfileCheck } from '@dsh-cloud/platform/profiles'
import type { PreflightReport } from '@dsh-cloud/contracts/runtime'
import type { RuntimeDriver } from '@dsh-cloud/runtime-driver'

export class VersionService {
  private readonly db: DatabaseAccess
  private readonly root: string
  private readonly driver: RuntimeDriver
  constructor(db: DatabaseAccess, root: string, driver: RuntimeDriver) {
    this.db = db
    this.root = resolve(root)
    this.driver = driver
  }

  async activate(agentId: string, versionId: string) {
    await this.db.transaction(async m => {
      await lockAgent(m, agentId)
      const version = await m.getRepository(VersionEntity).findOneBy({ id: versionId, agent_id: agentId, status: 'ready' })
      if (!version) throw new PlatformError(409, 'Version is not ready')
      await requireSessionDatabase(m, agentId)
      await m.getRepository(AgentEntity).update({ id: agentId }, { active_version_id: versionId })
    })
  }

  async upload(agentId: string, archive: Buffer, summary?: string) {
    const start = Date.now()
    const row: VersionRow = { id: randomUUID(), agent_id: agentId, artifact_path: '', base_version: BASE_VERSION,
      summary: summary ?? null, archive_size: archive.length, archive_sha256: createHash('sha256').update(archive).digest('hex'),
      status: 'building', preflight_report: null, created_at: Date.now() }
    await this.db.transaction(async m => {
      await requireAgent(m, agentId)
      await m.getRepository(VersionEntity).insert(row)
    })
    const artifact = join(this.root, agentId, row.id)
    const staging = await mkdtemp(join(tmpdir(), 'dsh-build-'))
    let buildLog = ''
    let ready = false
    let stage = 'unpack'
    const checks: ProfileCheck[] = []
    let report: PreflightReport = { ok: false, logs: [] }
    try {
      const source = join(staging, 'source')
      await mkdir(source)
      const tarball = join(staging, 'profile.tgz')
      await writeFile(tarball, archive)
      await extract({ file: tarball, cwd: source, strict: true, filter: (_path, entry) => {
        if (entry.type !== 'File' && entry.type !== 'Directory') throw new Error('Profile archives may only contain files and directories')
        if (entry.path.split('/').some(part => ['node_modules', '.git'].includes(part))) return false
        return true
      } })
      stage = 'audit'
      const audit = await auditProfile(source)
      checks.push(...audit.checks)
      const boot: ProfileCheck = { id: 'ephemeral_boot', title: '隔离子进程启动审计', status: 'skipped', detail: '尚未启动' }
      checks.push(boot)
      const failed = checks.filter(c => c.status === 'failed')
      if (failed.length) throw new Error(failed.map(c => c.detail).join('\n'))
      stage = 'install'
      const installed = await this.driver.install(source, artifact)
      buildLog = installed.log
      if (installed.code !== 0) throw new Error(`Profile install failed (${installed.code})`)
      stage = 'boot'
      const started = Date.now()
      report = await this.driver.preflight(artifact)
      boot.status = report.ok ? 'passed' : 'failed'
      boot.detail = report.error ?? `隔离启动通过，未连接数据库（${Date.now() - started}ms）`
    } catch (error) {
      report.error = error instanceof Error ? error.message : String(error)
      const boot = checks.find(c => c.id === 'ephemeral_boot')
      if (boot) {
        boot.status = stage === 'boot' ? 'failed' : 'skipped'
        boot.detail = stage === 'boot' ? report.error : '前置步骤失败'
      }
    }
    try {
      await this.db.transaction(m => m.getRepository(VersionEntity).update({ id: row.id }, { artifact_path: report.ok ? artifact : '', status: report.ok ? 'ready' : 'failed',
        preflight_report: JSON.stringify({
          ...report, stage: report.ok ? 'ready' : stage, checks, buildLog, durationMs: Date.now() - start,
        }) }))
      ready = report.ok
    } finally {
      await rm(staging, { recursive: true, force: true })
      if (!ready) await rm(artifact, { recursive: true, force: true })
    }
    return row.id
  }
}
