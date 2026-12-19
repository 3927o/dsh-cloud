/** Local OpenAI Chat Completions endpoint for the example Profile. */
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { json } from 'node:stream/consumers'

export async function startEchoServer(port = 0) {
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    const { model, messages } = await json(request) as { model: string; messages: { role: string; content: string | { text: string }[] }[] }
    const content = messages.findLast(m => m.role === 'user')?.content
    const text = 'echo: ' + (Array.isArray(content) ? content.map(block => block.text).join('') : content)
    const half = Math.ceil(text.length / 2)
    const chunk = { id: randomUUID(), object: 'chat.completion.chunk', model, created: Math.floor(Date.now() / 1000) }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const [index, delta] of [{ role: 'assistant', content: text.slice(0, half) }, { content: text.slice(half) }, {}].entries()) {
      const choices = [{ index: 0, delta, finish_reason: index === 2 ? 'stop' : null }]
      response.write('data: ' + JSON.stringify({ ...chunk, choices }) + '\n\n')
    }
    response.end('data: [DONE]\n\n')
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Echo server needs a TCP port')
  return {
    provider: { name: 'Echo', protocol: 'openai-completions' as const, baseURL: 'http://127.0.0.1:' + address.port + '/v1',
      apiKey: randomUUID(), models: [{ id: 'echo-1' }] },
    close: () => server[Symbol.asyncDispose](),
  }
}

if (import.meta.main) {
  const { provider } = await startEchoServer(8099)
  console.log('Echo · OpenAI Chat Completions · ' + provider.baseURL + ' · echo-1')
}
