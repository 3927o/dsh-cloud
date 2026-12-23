import { randomUUID } from 'node:crypto'
import { renameSync, writeFileSync } from 'node:fs'

export function saveFile(path: string, contents: string) {
  const temp = path + '.' + randomUUID()
  writeFileSync(temp, contents, { mode: 0o600, flag: 'wx' })
  renameSync(temp, path)
}
