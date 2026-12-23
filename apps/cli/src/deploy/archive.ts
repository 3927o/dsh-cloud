import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { create } from 'tar'
import { auditProfile } from '@dsh-cloud/platform/profiles'

const excluded = /^(?:\.dsh-cloud|\.git|node_modules|\.env.*|\.?(?:npmrc|pnpmrc|yarnrc|netrc)(?:\..*)?|\.?bunfig\.toml)$/i

async function manifest(root: string) {
  const files: string[] = []
  async function walk(dir: string) {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      if (excluded.test(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile()) files.push(path)
      else throw new Error('不允许上传符号链接或特殊文件，请移除 ' + JSON.stringify(path))
    }
  }
  await walk('')
  return files.sort()
}

export async function archiveProfile(dir: string, limit: number) {
  const files = await manifest(dir)
  const temp = await mkdtemp(join(tmpdir(), 'dsc-deploy-'))
  const snapshot = join(temp, 'profile')
  const file = join(temp, 'profile.tgz')
  try {
    // The audit and upload must see the same bytes even if the editor saves during confirmation.
    for (const path of files) {
      const target = join(snapshot, path)
      await mkdir(dirname(target), { recursive: true })
      await copyFile(join(dir, path), target)
    }
    const { checks } = await auditProfile(snapshot)
    const failed = checks.filter(c => c.status === 'failed')
    if (failed.length) throw new Error('本地静态检查失败，未上传。\n' + failed.map(c => c.title + ' · ' + c.detail).join('\n'))
    await create({ file, cwd: snapshot, gzip: true, portable: true, strict: true }, files.map(path => './' + path))
    const { size } = await stat(file)
    if (size > limit) throw new Error('压缩包 ' + size + ' 字节，超过平台上限 ' + limit + ' 字节，未上传。')
    return { files, archive: await readFile(file) }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
