import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { IncomingMessage } from 'node:http'
import { WebSocketServer } from 'ws'
import type { RuntimeEndpoint } from '@dsh-cloud/runtime-driver'
import type { RuntimeCredentials } from './credentials.ts'
import { RuntimeChannel } from './runtime-channel.ts'

export interface RuntimeIdentity { agentId: string; versionId: string; runtimeId: string }

export async function listenForRuntimes(endpoint: RuntimeEndpoint, credentials: RuntimeCredentials) {
  const pending = new Map<string, { identity: RuntimeIdentity; channel: RuntimeChannel }>()
  const server = new WebSocketServer({
    ...endpoint.listen,
    verifyClient: ({ req }: { req: IncomingMessage }) => pending.has(req.headers.authorization ?? ''),
  })
  server.on('connection', (socket, request) => {
    const authorization = request.headers.authorization!
    const ticket = pending.get(authorization)!
    pending.delete(authorization)
    ticket.channel.attach(socket)
  })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Runtime callback requires a TCP listener')
  const url = endpoint.callbackURL(address.port)

  return {
    issue(agentId: string, versionId: string) {
      const identity = { agentId, versionId, runtimeId: randomUUID() }
      const token = randomBytes(32).toString('base64url')
      const channel = new RuntimeChannel(credentials, agentId)
      pending.set('Bearer ' + token, { identity, channel })
      return {
        identity, channel, connection: { url, token },
        revoke() {
          pending.delete('Bearer ' + token)
          channel.close(new Error('Runtime stopped'))
        },
      }
    },
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  }
}
