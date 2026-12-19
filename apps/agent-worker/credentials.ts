import { addAbortListener } from 'node:events'
import { parseCredentialKey, type CredentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { CredentialAccess } from '@dsh-cloud/contracts/runtime'
import type { CredentialRepository } from '@dsh-cloud/platform-database'
import { isManagedCredential, isModelRef, resolveModelRef } from '@dsh-cloud/platform'

export class CredentialDenied extends Error {}

/** One coordinator for all active and draining versions managed by this Worker. */
export class RuntimeCredentials {
  private readonly repository: CredentialRepository
  private readonly queues = new Map<string, Set<() => void>>()
  constructor(repository: CredentialRepository) { this.repository = repository }

  private async exclusive<T>(agentId: string, key: CredentialKey, signal: AbortSignal | undefined, operation: () => Promise<T>) {
    if (isManagedCredential(key)) throw new CredentialDenied('Credentials are managed through the admin API')
    const id = agentId + '/' + key
    const queue = this.queues.get(id) ?? new Set<() => void>()
    const turn = Promise.withResolvers<void>()
    queue.add(turn.resolve)
    try {
      if (queue.size === 1) this.queues.set(id, queue)
      else {
        using cancel = signal && addAbortListener(signal, () => turn.reject(signal.reason))
        await turn.promise
      }
      signal?.throwIfAborted()
      return await operation()
    } finally {
      const [owner, next] = queue
      queue.delete(turn.resolve)
      if (!queue.size) this.queues.delete(id)
      else if (owner === turn.resolve) next()
    }
  }

  forAgent(agentId: string, signal?: AbortSignal): CredentialAccess {
    const repository = this.repository
    const readRecord = (key: CredentialKey) => repository.get<CredentialRecord>(agentId, key)
    return {
      async resolve(ref) {
        const value = isModelRef(ref) ? await resolveModelRef(ref, readRecord) : await repository.get<string>(agentId, ref)
        return value === undefined ? undefined : { value, source: 'platform' }
      },
      readRecord,
      async listRecords() {
        const rows = await repository.records(agentId)
        return rows.map(row => ({ key: parseCredentialKey(row.key), kind: row.record_kind! }))
      },
      modifyRecord: (key, mutate) => this.exclusive(agentId, key, signal, async () => {
        const current = await readRecord(key)
        // A remote refresh may block on external I/O. Neither a transaction nor a DB connection spans it.
        const next = await mutate(current)
        if (next === undefined) return current
        await repository.db.transaction(m => repository.put(m, { owner_id: agentId, key, kind: null }, next))
        return next
      }),
      deleteRecord: key => this.exclusive(agentId, key, signal, () =>
        repository.db.transaction(m => repository.remove(m, { owner_id: agentId, key, kind: null }))),
    }
  }
}
