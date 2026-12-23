import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'

export class Terminal {
  private muted = false
  private reader = createInterface({
    input: process.stdin, terminal: !!process.stdin.isTTY, historySize: 0,
    output: new Writable({ write: (chunk, _, done) => {
      if (!this.muted) process.stdout.write(chunk)
      done()
    } }),
  })
  private lines = this.reader[Symbol.asyncIterator]()

  constructor() {
    this.reader.on('SIGINT', () => this.close())
  }

  async ask(label: string, fallback = '', hidden = false) {
    process.stdout.write(label + (fallback ? ' [' + fallback + ']' : '') + ' ')
    this.muted = hidden
    try {
      const line = await this.lines.next()
      if (line.done) throw new Error('输入已结束，操作已取消。')
      return hidden ? line.value : line.value.trim() || fallback
    } finally {
      this.muted = false
      if (hidden || !process.stdin.isTTY) process.stdout.write('\n')
    }
  }

  async confirm(label: string) {
    return /^(y|yes|是)$/i.test(await this.ask(label + ' (y/N)'))
  }

  async choose<T extends { id: string; name: string }>(label: string, items: T[], current?: string) {
    const previous = items.findIndex(item => item.id === current)
    for (const [i, item] of items.entries()) {
      console.log('  ' + (i + 1) + '. ' + JSON.stringify(item.name) + (item.id ? ' · ' + item.id : '') + (i === previous ? '（上次选择）' : ''))
    }
    const value = await this.ask('选择' + label + '编号', previous >= 0 ? String(previous + 1) : items.length === 1 ? '1' : '')
    if (!/^[1-9]\d*$/.test(value) || !items[Number(value) - 1]) throw new Error(label + '编号无效。')
    return items[Number(value) - 1]
  }

  close() { this.reader.close() }
}
