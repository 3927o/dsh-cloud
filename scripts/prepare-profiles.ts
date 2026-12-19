/** Prepare the example Profile without publishing the base bundle to a registry. */
import { execFileSync } from 'node:child_process'
import { mkdir, copyFile, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const artifacts = join(root, 'artifacts')
await mkdir(artifacts, { recursive: true })
function run(command: string, args: string[], cwd: string) {
  execFileSync(process.platform === 'win32' ? `${command}.cmd` : command, args, { cwd, shell: process.platform === 'win32', stdio: 'inherit', windowsHide: true })
}
run('npm', ['pack', '--pack-destination', artifacts], join(root, 'packages/profile-base'))
const { version } = JSON.parse(await readFile(join(root, 'packages/profile-base/package.json'), 'utf8'))
const profile = join(root, 'examples/platform-guide')
await mkdir(join(profile, 'vendor'), { recursive: true })
await copyFile(join(artifacts, `dsh-cloud-profile-base-${version}.tgz`), join(profile, 'vendor/dsh-cloud-profile-base.tgz'))
run('pnpm', ['install', '--ignore-scripts'], profile)
