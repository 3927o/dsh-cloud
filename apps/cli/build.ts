import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'rolldown'
import { packProfileBase } from '../../scripts/prepare-profiles.ts'

// npm pack runs profile-base's prepack build before copying the tarball.
await packProfileBase(join(import.meta.dirname, 'template'))
const dist = join(import.meta.dirname, 'dist')
await build({
  input: join(import.meta.dirname, 'src/main.ts'),
  platform: 'node',
  output: { dir: dist, format: 'esm', cleanDir: true },
})
await copyFile(new URL('LICENSE', import.meta.resolve('yaml/package.json')), join(dist, 'yaml-LICENSE'))
