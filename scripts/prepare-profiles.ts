/** Ship the same unpublished base bundle with the CLI and the example Profile. */
import { execFileSync } from 'node:child_process'
import { mkdir, copyFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import base from '@dsh-cloud/profile-base/package.json' with { type: 'json' }

const root = resolve(import.meta.dirname, '..')
const artifacts = join(root, 'artifacts')
function run(command: string, args: string[], cwd: string) {
  execFileSync(process.platform === 'win32' ? `${command}.cmd` : command, args, { cwd, shell: process.platform === 'win32', stdio: 'inherit', windowsHide: true })
}

export async function packProfileBase(profile: string) {
  await mkdir(artifacts, { recursive: true })
  run('npm', ['pack', '--pack-destination', artifacts], join(root, 'packages/profile-base'))
  await mkdir(join(profile, 'vendor'), { recursive: true })
  await copyFile(join(artifacts, `dsh-cloud-profile-base-${base.version}.tgz`), join(profile, 'vendor/dsh-cloud-profile-base.tgz'))
}

if (import.meta.main) {
  const profile = join(root, 'examples/platform-guide')
  await packProfileBase(profile)
  run('pnpm', ['install', '--ignore-scripts'], profile)
}
