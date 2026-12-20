import test from 'node:test'
import assert from 'node:assert/strict'
import { generate, cloud } from '../providers.mjs'
test('Ollama streams only public content and releases memory', async (t) => {
  t.mock.method(globalThis, 'fetch', async (u, o) => {
    const d = JSON.parse(o.body)
    assert.equal(d.keep_alive, 0)
    assert.equal(d.options.num_ctx, 8192)
    assert.equal(d.think, false)
    assert.equal(d.options.num_predict, 1536)
    return new Response(
      '{"message":{"thinking":"private","content":"one"}}\n{"message":{"content":" two"},"done":true,"eval_count":2}\n',
    )
  })
  const r = await generate(
    { prompt: 'demo', model: 'test', ctx: 8192, think: 'off', maxOutput: 1536 },
    new AbortController().signal,
    () => {},
  )
  assert.equal(r.text, 'one two')
  assert.equal(r.output, 2)
})
test('Search, Messages, Responses and Chat adapters', async (t) => {
  let data
  t.mock.method(globalThis, 'fetch', async (u, o) => {
    assert.equal(o.redirect, 'error')
    return Response.json(data)
  })
  for (const [type, body] of [
    ['Compatible', { choices: [{ message: { content: 'ok' } }] }],
    ['Anthropic', { content: [{ type: 'text', text: 'ok' }] }],
    [
      'Responses',
      { output: [{ content: [{ type: 'output_text', text: 'ok' }] }] },
    ],
    ['Tavily', { results: [{ title: 'ok' }] }],
    ['Firecrawl', { data: { web: [{ title: 'ok' }] } }],
    ['Exa', { results: [{ title: 'ok' }] }],
  ]) {
    data = body
    const r = await cloud(
      { type, model: 'fake', url: 'https://example.org/chat' },
      { prompt: 'test' },
      'dummy',
    )
    assert.equal(r.text.trim(), 'ok')
  }
})
