import type { WebSocket } from 'ws'
import type { CredentialAccess, CredentialRequest, MutateRecord, RuntimeMessage, WorkerMessage } from '@dsh-cloud/contracts/runtime'

interface Pending {
  resolve(value: unknown): void
  reject(error: unknown): void
  mutate?: MutateRecord
}

export class WorkerChannel {
  private readonly socket: WebSocket
  private readonly pending = new Map<number, Pending>()
  private sequence = 0

  constructor(socket: WebSocket, dispatch: (message: Extract<WorkerMessage, { type: 'run.start' | 'run.cancel' }>) => void) {
    this.socket = socket
    socket.on('message', data => {
      const message: WorkerMessage = JSON.parse(data.toString())
      if (message.type === 'run.start' || message.type === 'run.cancel') return dispatch(message)
      const pending = this.pending.get(message.id)!
      if (message.type === 'credentials.mutate') {
        void this.mutate(message, pending)
      } else {
        this.pending.delete(message.id)
        if (message.error) pending.reject(new Error(message.error))
        else pending.resolve(message.value)
      }
    })
    socket.once('close', () => {
      for (const pending of this.pending.values()) pending.reject(new Error('Worker disconnected'))
      this.pending.clear()
    })
  }

  send(message: RuntimeMessage) {
    if (this.socket.readyState !== this.socket.OPEN) throw new Error('Worker disconnected')
    this.socket.send(JSON.stringify(message))
  }

  private async mutate({ id, current }: Extract<WorkerMessage, { type: 'credentials.mutate' }>, pending: Pending) {
    try {
      const record = await pending.mutate!(current)
      this.send({ type: 'credentials.changed', id, record })
    } catch (error) {
      pending.reject(error)
      if (this.socket.readyState === this.socket.OPEN) this.send({ type: 'credentials.changed', id, aborted: true })
    }
  }

  private request<T>(request: CredentialRequest, mutate?: MutateRecord): Promise<T> {
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      this.send({ type: 'credentials.request', id, request })
      this.pending.set(id, { resolve: value => resolve(value as T), reject, mutate })
    })
  }

  readonly credentials: CredentialAccess = {
    resolve: ref => this.request({ method: 'resolve', ref }),
    readRecord: key => this.request({ method: 'readRecord', key }),
    listRecords: () => this.request({ method: 'listRecords' }),
    modifyRecord: (key, mutate) => this.request({ method: 'modifyRecord', key }, mutate),
    deleteRecord: key => this.request({ method: 'deleteRecord', key }),
  }
}
