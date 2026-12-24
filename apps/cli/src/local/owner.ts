import { once } from 'node:events'
import { open, stat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { tryLockExclusive } from '@deepseek-ai/node-addon-system/flock'

// Both locks belong to the process. Never unlink a live lock file or reclaim it by age.
export async function ownProject(dir: string) {
  try {
    if (process.platform === 'win32') {
      const { dev, ino } = await stat(dir, { bigint: true })
      const pipe = createServer(socket => socket.destroy())
      pipe.listen('\\\\.\\pipe\\dsc-dev-' + dev + '-' + ino)
      await once(pipe, 'listening')
      return pipe
    }
    const file = await open(join(dir, 'dev.lock'), 'a', 0o600)
    try {
      await tryLockExclusive(file.fd)
      return file
    } catch (error) {
      await file.close()
      throw error
    }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code !== 'EAGAIN' && code !== 'EWOULDBLOCK' && code !== 'EADDRINUSE') throw error
    throw new Error('此项目已启动 dsc dev。请使用已有工作台，或先退出原进程。')
  }
}
