import { isModelRef, PlatformError } from '@dsh-cloud/platform'
import { requireAgent, type CredentialRepository } from '@dsh-cloud/platform-database'

export function listCredentials(credentials: CredentialRepository, agentId: string) {
  return credentials.db.read(async m => {
    await requireAgent(m, agentId)
    const rows = await credentials.list<string>(m, agentId, 'secret')
    return rows.map(({ key, value, updatedAt }) => ({
      ref: key, updatedAt, preview: '••••' + (value.length > 8 ? value.slice(-4) : ''),
    }))
  })
}

export function setCredential(credentials: CredentialRepository, agentId: string, ref: string, value?: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref) || isModelRef(ref)) throw new PlatformError(400, 'Invalid or reserved credential reference')
  return credentials.db.transaction(async m => {
    await requireAgent(m, agentId)
    const address = { owner_id: agentId, kind: 'secret', key: ref } as const
    if (value === undefined) await credentials.remove(m, address)
    else await credentials.put(m, address, value)
  })
}
