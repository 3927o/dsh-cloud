import { registerHooks } from 'node:module'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { RuntimeResolution } from '@deepseek-ai/dsh-app-boot'

/** DSH's resolver prefers physical Profile copies. Pin shared services to the host even under pnpm. */
export function pinHostModules(installAnchor: string, resolution: RuntimeResolution) {
  const shared = new Map(resolution.entries.filter(entry => entry.scope === 'installation'
    && (/^@deepseek-ai\/(dsh-|cordis)/.test(entry.name) || entry.name === '@dsh-cloud/profile-base'))
    .map(entry => [entry.name, { parentURL: pathToFileURL(entry.declarer ?? installAnchor).href, dir: realpathSync(entry.packageDir) }]))
  return registerHooks({ resolve(specifier, context, nextResolve) {
    const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!
    const host = shared.get(name)
    const result = nextResolve(specifier, host ? { ...context, parentURL: host.parentURL } : context)
    if (!result.url.startsWith('file:')) return result
    // DSH's CommonJS resolver can hand Node an already-resolved physical Profile path.
    const path = fileURLToPath(result.url).replaceAll('\\', '/')
    const packagePath = /.*\/node_modules\/(@deepseek-ai\/[^/]+|@dsh-cloud\/profile-base)\/(.+)$/.exec(path)
    const owner = packagePath && shared.get(packagePath[1]!)
    return owner ? { ...result, url: pathToFileURL(join(owner.dir, packagePath![2]!)).href } : result
  } })
}
