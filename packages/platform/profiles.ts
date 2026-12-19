import { readFile, readdir, cp, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, relative } from 'node:path'
import { isScalar, LineCounter, parse, parseDocument, visit } from 'yaml'
import type { DatabaseSlots } from '@dsh-cloud/profile-base'

const require = createRequire(import.meta.url)
const base = require('@dsh-cloud/profile-base/package.json') as { version: string; dependencies: Record<string, string> }
export const BASE_VERSION = base.version
export const DSH_VERSION = base.dependencies['@deepseek-ai/dsh-agent']!
const forbidden = /^(pg|postgres|mysql|mysql2|better-sqlite3|sqlite3|mariadb|oracledb|tedious|@libsql\/client)$|^@deepseek-ai\/dsh-(session-persistence-.+|credentials-local|database.*)$/

export async function copyProfile(source: string, target: string): Promise<void> {
  await cp(source, target, { recursive: true, filter: path => !['node_modules', '.git'].includes(path.split(/[\\/]/).at(-1)!) })
  await symlink(join(source, 'node_modules'), join(target, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
}

export function databaseSlots(value: unknown): DatabaseSlots {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('dshCloud.databases must be an object')
  for (const [slot, declaration] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(slot) || !declaration || typeof declaration !== 'object' || Array.isArray(declaration)
      || Object.keys(declaration).some(key => key !== 'readonly')
      || ('readonly' in declaration && typeof declaration.readonly !== 'boolean')) throw new Error(`Invalid database slot: ${slot}`)
  }
  return value as DatabaseSlots
}

export async function readProfile(dir: string) {
  const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  if (manifest.dependencies?.['@dsh-cloud/profile-base'] !== BASE_VERSION
    || !manifest.dsh?.profile?.bundles?.includes('@dsh-cloud/profile-base')) throw new Error(`Profile must use @dsh-cloud/profile-base ${BASE_VERSION}`)
  const slots = databaseSlots(manifest.dshCloud?.databases)
  return { manifest, slots }
}

const modelPlugin = /^@deepseek-ai\/dsh-(?:agent-default-model|llm(?:-.*)?|deepseek-auth)$/

function duplicateModelPlugins(source: string, path: string) {
  const lines = new LineCounter()
  const document = parseDocument(source, { lineCounter: lines })
  const duplicates: string[] = []
  visit(document, {
    Pair(_, { key, value }) {
      if (!isScalar(key) || key.value !== 'name' || !isScalar(value) || !modelPlugin.test(String(value.value))) return
      duplicates.push(path + ':' + lines.linePos(value.range![0]).line + ' · ' + value.value)
    },
  })
  return duplicates
}

export interface ProfileCheck {
  id: 'lockfile_exact' | 'no_host_deps' | 'yaml_no_env' | 'platform_models' | 'ephemeral_boot'
  title: string
  status: 'passed' | 'failed' | 'skipped'
  detail: string
}

export async function auditProfile(dir: string) {
  const versions: Record<string, string> = {}
  const issues: string[] = []
  const describe = (error: unknown) => (error as Error).message.replaceAll(dir, '.')
  const banned = new Set<string>()
  const unsafe: string[] = []
  const duplicates: string[] = []
  let scanned = 0
  let profile: Awaited<ReturnType<typeof readProfile>> | undefined
  let graph = false
  try { profile = await readProfile(dir) }
  catch (error) { issues.push(describe(error)) }
  try {
    const lock = parse(await readFile(join(dir, 'pnpm-lock.yaml'), 'utf8'))
    const root = lock?.importers?.['.']
    if (!lock?.packages || !root) throw new Error('A pnpm lockfile with a root importer is required')
    graph = true
    // 未发布的基础包可随 Profile 携带，安装后由预检子进程核对实际版本。
    const baseVersion = root.dependencies?.['@dsh-cloud/profile-base']?.version?.split('(')[0]
    if (baseVersion !== BASE_VERSION && !/^file:.*\.tgz$/.test(baseVersion)) issues.push('Invalid profile-base lockfile entry')
    for (const group of [root.dependencies, root.devDependencies, root.optionalDependencies]) {
      for (const [name, dep] of Object.entries(group ?? {})) {
        if (String((dep as { version: string }).version).startsWith('link:')) issues.push('Linked dependency: ' + name)
      }
    }
    for (const [key, value] of Object.entries(lock.packages)) {
      const match = /^(@[^/]+\/[^@]+|[^@]+)@(.+)$/.exec(key)
      if (!match) { issues.push('Unrecognized lockfile package: ' + key); continue }
      const [, name, raw] = match
      const version = raw.split('(')[0]
      if (forbidden.test(name)) banned.add(name)
      const expected = name.startsWith('@deepseek-ai/dsh-') ? DSH_VERSION : base.dependencies[name]
      if (expected) {
        if (version !== expected) issues.push(`Version mismatch: ${name}@${version}, expected ${expected}`)
        versions[name] = version
      }
      if ((value as { resolution?: { directory?: string } }).resolution?.directory) issues.push('Linked dependency: ' + name)
    }
  } catch (error) { issues.push(describe(error)) }

  async function scan(path: string): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const file = join(path, entry.name)
      if (entry.isDirectory()) await scan(file)
      else if (/\.ya?ml$/i.test(file) && entry.name !== 'pnpm-lock.yaml') {
        scanned++
        const source = await readFile(file, 'utf8')
        if (/process\s*\.\s*env\b/.test(source)) unsafe.push(relative(dir, file))
        duplicates.push(...duplicateModelPlugins(source, relative(dir, file)))
      }
    }
  }
  await scan(dir)
  const checks: ProfileCheck[] = [
    { id: 'lockfile_exact', title: 'pnpm-lock.yaml 精确锁定', status: issues.length ? 'failed' : 'passed',
      detail: issues.join('\n') || `DSH ${DSH_VERSION} · ${Object.keys(versions).length} 项共享依赖` },
    { id: 'no_host_deps', title: '无宿主接管依赖', status: !graph ? 'skipped' : banned.size ? 'failed' : 'passed',
      detail: !graph ? '依赖图不可用' : banned.size ? '禁止依赖 ' + [...banned].join(', ') : '未检测到禁止依赖' },
    { id: 'platform_models', title: '平台统一装配模型', status: duplicates.length ? 'failed' : 'passed',
      detail: duplicates.length ? '请将连接与默认模型迁至运行配置，移除以下重复插件后重新发布。\n' + duplicates.join('\n') : '未发现重复模型插件' },
    { id: 'yaml_no_env', title: 'YAML 安全审计', status: unsafe.length ? 'failed' : 'passed',
      detail: unsafe.length ? 'process.env · ' + unsafe.join(', ') : `已扫描 ${scanned} 个 YAML 文件` },
  ]
  return { profile, versions, checks }
}

export async function inspectProfile(dir: string) {
  const { profile, versions, checks } = await auditProfile(dir)
  const failed = checks.find(c => c.status === 'failed')
  if (failed) throw new Error(failed.detail)
  return { ...profile!, versions }
}
