import { spawnSync } from 'node:child_process'
import { cp, lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { inspectProfile } from '@dsh-cloud/platform/profiles'
import base from '@dsh-cloud/profile-base/package.json' with { type: 'json' }
import { saveFile } from './files.ts'

export async function ensureLocalDirectory(dir: string) {
  const local = join(dir, '.dsh-cloud')
  await mkdir(local, { recursive: true })
  if (!(await lstat(local)).isDirectory()) throw new Error('.dsh-cloud 必须是项目内的普通目录。')
  saveFile(join(local, '.gitignore'), '*\n')
}

export async function initProfile(dir: string) {
  try { await mkdir(dir, { recursive: true }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`目标路径已被占用，请指定新目录或空目录。路径为 ${dir}`)
    throw error
  }
  const [conflict] = await readdir(dir)
  if (conflict) throw new Error(`目录非空，已存在 ${join(dir, conflict)}。请指定新目录或空目录。`)

  await ensureLocalDirectory(dir)
  const manifest = {
    name: basename(dir),
    private: true,
    type: 'module',
    dependencies: {
      '@dsh-cloud/profile-base': base.version,
      '@deepseek-ai/cordis': base.dependencies['@deepseek-ai/cordis'],
      '@deepseek-ai/dsh-tools': base.dependencies['@deepseek-ai/dsh-tools'],
    },
    dsh: { profile: { bundles: ['@dsh-cloud/profile-base'] } },
  }
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
  await writeFile(join(dir, '.gitignore'), 'node_modules/\n', { flag: 'wx' })
  const template = join(import.meta.dirname, '../template')
  for (const entry of await readdir(template)) {
    await cp(join(template, entry), join(dir, entry), { recursive: true, force: false, errorOnExist: true })
  }

  installDependencies(dir, false)
  await inspectProfile(dir)
}

export function installDependencies(dir: string, frozen: boolean) {
  const windows = process.platform === 'win32'
  const args = ['install', frozen ? '--frozen-lockfile' : '--no-frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile']
  const result = spawnSync(windows ? 'pnpm.cmd' : 'pnpm', args, {
    cwd: dir, shell: windows, windowsHide: true, stdio: 'inherit',
  })
  if (result.error || result.status !== 0) {
    const reason = (result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
      ? '未找到 pnpm，请先安装 pnpm'
      : result.error?.message ?? result.signal ?? `pnpm 安装失败，退出码 ${result.status}`
    throw new Error(`${reason}。请在 ${dir} 中重试 pnpm ${args.join(' ')}。`)
  }
}
