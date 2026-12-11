/** Build portable example Profiles without publishing the base bundle to a registry. */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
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
for (const dir of ['examples/echo-agent', 'profiles/onboarding-qa']) {
  const path = join(root, dir)
  await mkdir(join(path, 'vendor'), { recursive: true })
  await copyFile(join(artifacts, `dsh-cloud-profile-base-${version}.tgz`), join(path, 'vendor/dsh-cloud-profile-base.tgz'))
  run('pnpm', ['install', '--ignore-scripts'], path)
  if (existsSync(join(path, 'maintenance/package.json'))) run('npm', ['ci'], join(path, 'maintenance'))
}
