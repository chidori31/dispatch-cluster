import test from 'node:test'
import assert from 'node:assert/strict'
import { generate, cloud } from '../providers.mjs'
test('Groq chat streams public text and accounts for x_groq usage', async t => {
  const previews = []
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions')
    assert.equal(opts.redirect, 'error')
    const body = JSON.parse(opts.body)
    assert.equal(body.stream, true)
    assert.equal(body.reasoning_format, 'hidden')
    assert.equal(body.reasoning_effort, 'low')
    const events = [
      {choices:[{delta:{reasoning:'internal'}}]},
      {choices:[{delta:{content:'ok'}}]},
      {choices:[{delta:{},finish_reason:'stop'}],x_groq:{usage:{prompt_tokens:173,completion_tokens:37}}},
    ]
    return new Response(events.map(e => 'data: '+JSON.stringify(e)+'\n\n').join('')+'data: [DONE]\n\n',
      {headers:{'Content-Type':'text/event-stream'}})
  })
  for (const model of ['openai/gpt-oss-20b','openai/gpt-oss-120b']) {
    const result = await cloud({type:'Groq',model,think:'off'}, {prompt:'demo'}, 'fixture',
      AbortSignal.timeout(2000), text => previews.push(text))
    assert.equal(result.text,'ok')
    assert.equal(result.input,173)
    assert.equal(result.output,37)
    assert.ok(result.firstTextMs >= 0)
  }
  assert.deepEqual(previews,['ok','ok'])
})

test('Groq blocks truncated streams and does not retry quota failures', async t => {
  const agent = {type:'Groq',model:'fixture'}
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(JSON.parse(opts.body).reasoning_format, undefined)
    if (++calls === 1) return new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
      {headers:{'Content-Type':'text/event-stream'}})
    return new Response('redacted', {status:429})
  })
  const send = () => cloud(agent,{prompt:'demo'},'fixture',AbortSignal.timeout(2000),()=>{})
  await assert.rejects(send,/Поток прерван/)
  await assert.rejects(send,/^Error: HTTP 429$/)
  assert.equal(calls,2)
})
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
