import { watch, type FSWatcher } from 'node:fs'
import { LocalRuntime } from './host.ts'
import type { LocalSettings } from './settings.ts'
import type { LocalState } from './protocol.ts'
import { PlatformError } from '@dsh-cloud/platform'

export class RuntimeManager {
  private host?: LocalRuntime
  private watcher: FSWatcher
  private timer?: NodeJS.Timeout
  private loading = false
  private pending = false
  private closed = false
  private active = 0
  private error?: string
  private logs: string[] = []
  private start: () => LocalRuntime
  private notify: () => void

  constructor(dir: string, settings: LocalSettings, notify: () => void) {
    this.notify = notify
    this.start = () => new LocalRuntime(dir, settings, message => {
      this.logs.push(message.trimEnd().slice(-8192))
      if (this.logs.length > 200) this.logs.shift()
      notify()
    }, reason => { this.error = reason; notify() })
    this.watcher = watch(dir, { recursive: true }, (_, file) => {
      if (file && /(^|[/\\])(\.dsh-cloud|\.git|node_modules)([/\\]|$)/.test(file)) return
      this.pending = true
      clearTimeout(this.timer)
      this.timer = setTimeout(() => { this.timer = undefined; void this.reload() }, 180)
      notify()
    })
    this.pending = true
    void this.reload()
  }

  state() {
    const status: LocalState['status'] = this.loading ? 'loading' : this.pending ? 'pending' : this.error ? 'error' : 'ready'
    return { status, error: this.error, logs: this.logs, ...(this.host?.inventory ?? { plugins: [], tools: [] }) }
  }

  private async reload() {
    if (this.closed || this.loading || this.active || this.timer || !this.pending) return
    this.pending = false
    this.loading = true
    this.error = undefined
    this.notify()
    try {
      await this.host?.close()
      if (this.closed) return
      this.host = this.start()
      await this.host.ready
    } catch (error) {
      this.error = (error as Error).message
      await this.host?.close()
      this.host = undefined
    } finally {
      this.loading = false
      this.notify()
      void this.reload()
    }
  }

  async use<T>(execute: (host: LocalRuntime) => Promise<T>) {
    if (this.closed || !this.host || this.state().status !== 'ready') throw new PlatformError(409, 'Runtime 尚未就绪，请查看插件与日志。')
    this.active++
    try { return await execute(this.host) }
    finally { this.active--; void this.reload() }
  }

  async close() {
    this.closed = true
    this.watcher.close()
    clearTimeout(this.timer)
    await this.host?.close()
  }
}
