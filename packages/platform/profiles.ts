import { readFile, readdir, cp, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { parse } from 'yaml'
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

/** Validate the actual dependency graph, including transitive packages, before importing Profile code. */
export async function inspectProfile(dir: string) {
  const profile = await readProfile(dir)
  const lock = parse(await readFile(join(dir, 'pnpm-lock.yaml'), 'utf8'))
  if (!lock.packages || !lock.importers?.['.']) throw new Error('A pnpm lockfile with a root importer is required')
  const versions: Record<string, string> = {}
  for (const [key, value] of Object.entries(lock.packages)) {
    const match = /^(@[^/]+\/[^@]+|[^@]+)@(.+)$/.exec(key)
    if (!match) throw new Error(`Unrecognized lockfile package: ${key}`)
    const [, name, rawVersion] = match
    const version = rawVersion!.split('(')[0]!
    if (forbidden.test(name!)) throw new Error(`Host-owned dependency is not allowed: ${name}`)
    const isDsh = name!.startsWith('@deepseek-ai/dsh-')
    const sharedVersion = base.dependencies[name!]
    if (isDsh || sharedVersion) {
      const expected = isDsh ? DSH_VERSION : sharedVersion
      if (version !== expected) throw new Error(`Version mismatch: ${name}@${version}, expected ${expected}`)
      versions[name!] = version
    }
    // Reject local links for runtime libraries; an uploaded tarball remains self-contained.
    const resolution = (value as { resolution?: { directory?: string } }).resolution
    if (resolution?.directory) throw new Error(`Linked dependency is not portable: ${name}`)
  }
  async function scan(path: string): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const file = join(path, entry.name)
      if (entry.isDirectory()) await scan(file)
      else if (/\.ya?ml$/.test(file) && entry.name !== 'pnpm-lock.yaml' && /process\s*\.\s*env\b/.test(await readFile(file, 'utf8'))) {
        throw new Error(`YAML cannot read process.env: ${file}`)
      }
    }
  }
  await scan(dir)
  return { ...profile, versions }
}
