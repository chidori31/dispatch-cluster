import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'
import { cloud, urls, search } from '../providers.mjs'

test('loopback gateway contracts and limits', async t => {
  let request, headers, reply, status = 200
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    request = JSON.parse(raw)
    headers = req.headers
    if (reply !== undefined) res.writeHead(status).end(reply)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const local = 'http://127.0.0.1:' + server.address().port
  const real = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url, opts) => real(local + new URL(url).pathname, opts))
  const run = (type, signal, maxOutput = 512) => cloud({
    type, maxOutput, model: '@cf/test', url: type === 'Cloudflare' ? 'a'.repeat(32) : local,
  }, { prompt: 'fixture' }, 'dummy', signal)
  for (const type of Object.keys(urls)) {
    const messages = ['Anthropic', 'CustomMessages'].includes(type)
    const responses = type.endsWith('Responses')
    const body = search.includes(type) ? { results: [{ title: 'ok' }] }
      : messages ? { content: [{ type: 'text', text: 'ok' }], stop_reason: 'max_tokens' }
      : responses ? { output: [{ content: [{ type: 'output_text', text: 'ok' }] }], status: 'incomplete' }
      : type === 'Cohere' ? { message: { content: [{ text: 'ok' }] }, finish_reason: 'MAX_TOKENS' }
      : type === 'Cloudflare' ? { result: { response: 'ok' } }
      : { choices: [{ message: { content: 'ok' }, finish_reason: 'length' }] }
    reply = JSON.stringify({ ...body, usage: { input_tokens: 7, output_tokens: 2 } })
    const result = await run(type)
    assert.equal(result.text.trim(), 'ok')
    assert.equal(result.output, 2)
    assert.equal(result.input, 7)
    if (messages || type === 'Exa') assert.equal(headers['x-api-key'], 'dummy')
    else assert.equal(headers.authorization, 'Bearer dummy')
    if (search.includes(type)) assert.equal(request.query, 'fixture')
    else {
      assert.equal(result.cut, type !== 'Cloudflare')
      assert.equal(request[responses ? 'max_output_tokens' : type === 'OpenAI' ? 'max_completion_tokens' : 'max_tokens'], 512)
    }
  }
  for (status of [402, 429, 503]) await assert.rejects(run('OpenAI'), new RegExp('HTTP ' + status))
  status = 200
  reply = 'private'
  await assert.rejects(run('OpenAI', undefined, 9000), /^Error: Некорректный JSON провайдера$/)
  assert.equal(request.max_completion_tokens, 4096)
  reply = 'x'.repeat(1048577)
  await assert.rejects(run('OpenAI'), /1 MiB/)
  reply = undefined
  await assert.rejects(run('OpenAI', AbortSignal.timeout(150)), { name: 'TimeoutError' })
})
