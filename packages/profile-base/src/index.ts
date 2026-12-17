import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { boot, loadProfileDirectory, createRuntimeResolution, PluginPackages } from '@deepseek-ai/dsh-app-boot'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { pinHostModules } from './resolution.ts'

export { wrapRunInput, getRunContext } from './run-context.ts'
export type { Database, DatabaseConnection, DatabaseQuery, DatabaseSlots } from './databases.ts'

export interface BootProfileOptions {
  prepare?: (ctx: Context) => void | Promise<void>
  patches?: PatchOptions[]
  installAnchor?: string
}

/** Shared local/host startup. The host's installation owns DSH module identities. */
export async function bootProfile(dir: string, options: BootProfileOptions = {}): Promise<Context> {
  const installAnchor = options.installAnchor ?? resolve(dir, 'package.json')
  const profile = loadProfileDirectory('dsh-cloud', resolve(dir), installAnchor)
  if (profile.skippedBundles.length) throw new Error(`Skipped bundles: ${JSON.stringify(profile.skippedBundles)}`)
  const resolution = await createRuntimeResolution({ installAnchor, profile })
  return boot('dsh-cloud', fileURLToPath(new URL('../empty.yml', import.meta.url)),
    [...profile.layers.flatMap(layer => layer.patches), ...profile.patches, ...options.patches ?? []], async ctx => {
      await ctx.plugin(PluginPackages, { resolution })
      const hooks = pinHostModules(installAnchor, resolution)
      ctx.effect(() => () => hooks.deregister(), 'host module identities')
      await options.prepare?.(ctx)
    }, pathToFileURL(resolve(dir, 'package.json')).href)
}
