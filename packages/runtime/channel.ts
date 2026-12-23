import type { CredentialAccess, CredentialRequest, MutateRecord, RuntimeMessage, WorkerMessage } from '@dsh-cloud/contracts/runtime'

interface Pending {
  resolve(value: unknown): void
  reject(error: unknown): void
  mutate?: MutateRecord
}

export type CredentialReply = Extract<WorkerMessage, { id: number }>
export type CredentialCall = Extract<RuntimeMessage, { id: number }>

export class CredentialChannel {
  private readonly send: (message: CredentialCall) => void
  private readonly pending = new Map<number, Pending>()
  private sequence = 0
  constructor(send: (message: CredentialCall) => void) { this.send = send }

  receive(message: CredentialReply) {
    const pending = this.pending.get(message.id)!
    if (message.type === 'credentials.mutate') return void this.mutate(message, pending)
    this.pending.delete(message.id)
    if (message.error) pending.reject(new Error(message.error))
    else pending.resolve(message.value)
  }

  close() {
    for (const pending of this.pending.values()) pending.reject(new Error('Worker disconnected'))
    this.pending.clear()
  }

  private async mutate({ id, current }: Extract<WorkerMessage, { type: 'credentials.mutate' }>, pending: Pending) {
    try {
      const record = await pending.mutate!(current)
      this.send({ type: 'credentials.changed', id, record })
    } catch (error) {
      pending.reject(error)
      if (this.pending.has(id)) this.send({ type: 'credentials.changed', id, aborted: true })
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
