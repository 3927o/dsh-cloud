import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'rolldown'
import { extract } from 'tar'
import { packProfileBase } from '../../scripts/prepare-profiles.ts'
import manifest from './package.json' with { type: 'json' }

const template = join(import.meta.dirname, 'template')
await packProfileBase(template)
const dist = join(import.meta.dirname, 'dist')
const host = join(dist, 'host')
const external = [...Object.keys(manifest.dependencies), '@deepseek-ai/node-addon-system/flock']
await build({
  input: join(import.meta.dirname, 'src/main.ts'), external, platform: 'node',
  output: { dir: dist, format: 'esm', cleanDir: true },
})
await copyFile(new URL('LICENSE', import.meta.resolve('yaml/package.json')), join(dist, 'yaml-LICENSE'))
// Use the real base as the installation anchor. Self-references and Profile plugins must share its Run Context.
await build({
  input: join(import.meta.dirname, 'src/local/runtime.ts'),
  external: [...external, '@dsh-cloud/profile-base'], platform: 'node',
  output: { dir: host, format: 'esm' },
})
await extract({ file: join(template, 'vendor/dsh-cloud-profile-base.tgz'), cwd: host, strip: 1 })
