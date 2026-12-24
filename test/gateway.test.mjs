import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'
import { cloud, urls, search } from '../providers.mjs'
import { audit } from '../bench-audit.mjs'
import { readAttempt } from '../bench-stream.mjs'

test('benchmark stream measures tokens only on completion and rejects truncated text', async () => {
  const text = '{"message":{"content":"D"}}\n'
  const sample = {}
  await readAttempt(new Response(text + '{"done":true,"prompt_eval_count":17,"eval_count":2,"eval_duration":100000000}'), sample, performance.now())
  assert.equal(sample.answer, 'D')
  assert.equal(sample.inputTokens, 17)
  assert.equal(sample.outputTokens, 2)
  assert.equal(sample.tps, 20)
  assert.ok(sample.ttft >= 0)
  for (const response of [new Response(text), new Response('private'),
    new Response('{"error":"private"}'), new Response(null, {status:204}),
    new Response('private', {status:429})]) {
    const attempt = {}
    await assert.rejects(readAttempt(response, attempt, performance.now()),
      /^(Error: )(HTTP 429|Incomplete benchmark stream|Invalid benchmark frame|Benchmark provider error)$/)
    assert.equal(attempt.answer, undefined)
  }
})

function fixture() {
  return Array.from({length:50}, (_,i) => {
    const id = i + 1
    const sku = id % 5 === 0 ? 'X' : id % 2 ? 'A' : 'B'
    const quantity = id % 7 ? id : 0
    const expected = sku === 'X' || !quantity ? 'C' : 'D'
    return {id, mode:'single', prompt:'SKU '+sku+', quantity '+quantity, expected,
      answer:expected, correct:true, success:true, calls:1, ms:id*2, ttft:id, end:id*3,
      attempts:[{answer:expected, inputTokens:5, outputTokens:1}]}
  })
}

test('benchmark audit counts retry tokens and keeps missing measurements unknown', () => {
  const rows = fixture()
  rows[0].attempts.unshift({answer:'C', inputTokens:5, outputTokens:1})
  rows[0].calls++
  const report = audit(rows.reverse())
  assert.deepEqual(report.fixed, [1])
  assert.deepEqual(report.tokens, {input:255,output:51})
  assert.equal(report.p95TaskWithInferenceMs,96)
  assert.equal(report.p95FirstTextMs,48)
  delete rows[0].attempts[0].inputTokens
  assert.equal(audit(rows).tokens, null)
})

test('benchmark rejects changed inputs, inconsistent outcomes, missing or duplicate cases', () => {
  for (const patch of [{id:2}, {id:51}, {prompt:'SKU A, quantity 3'}, {correct:false},
    {calls:2}, {expected:'C'}, {mode:'agent'}, {attempts:[{answer:'C'}]}]) {
    const rows = fixture()
    Object.assign(rows[0], patch)
    assert.throws(() => audit(rows))
  }
  assert.throws(() => audit(fixture().slice(1)))
})

test('idle deadline covers headers and interrupted bodies, ignoring SSE heartbeats', { timeout: 8000 }, async t => {
  let mode = 'headers'
  const server = createServer((req, res) => {
    req.resume()
    if (mode === 'headers') return
    if (mode === 'json') return res.write('{"choices":[')
    if (mode === 'blank') return res.end(JSON.stringify({choices:[{message:{content:'  '}}]}))
    res.writeHead(200, {'Content-Type':'text/event-stream'})
    if (mode === 'success') {
      res.write('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n')
      return res.end('data: [DONE]\n\n')
    }
    res.write(': heartbeat\n\n')
    const timer = setInterval(() => res.write(': heartbeat\n\n'), 25)
    res.once('close', () => clearInterval(timer))
  })
  server.listen(0, '127.0.0.1')
  await once(server,'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const agent = {type:'Compatible',model:'fixture',url:'http://127.0.0.1:'+server.address().port}
  const previews = []
  const run = (ms, signal) => cloud(agent,{prompt:'test'},'',signal,text=>previews.push(text),ms)
  await assert.rejects(run(-1), /Invalid DISPATCH_HTTP_IDLE_MS/)
  for (mode of ['headers', 'json', 'heartbeat']) {
    await assert.rejects(run(300), {name:'TimeoutError',message:'Provider idle timeout'})
  }
  assert.deepEqual(previews, [])
  const cancel = new AbortController()
  const pending = run(1500,cancel.signal)
  cancel.abort(new Error('cancelled by operator'))
  await assert.rejects(pending,/cancelled by operator/)
  mode = 'blank'
  await assert.rejects(run(1500),/Нет текстового ответа/)
  mode = 'success'
  const result = await run(1500)
  assert.equal(result.text,'ok')
  assert.deepEqual(previews,['ok'])
  assert.ok(Number.isFinite(result.firstTextMs) && result.firstTextMs >= 0)
})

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
import { readEvents } from '../sse.mjs'

test('HTTP 200 cannot turn failed or filtered output into a completed plan', async t => {
  const choice = { message: { content: 'partial' } }
  const output = [{ content: [{ type: 'output_text', text: 'partial' }] }]
  let body
  t.mock.method(globalThis, 'fetch', async () => Response.json(body))
  for (const [type, response] of [
    ['OpenAI', { choices: [choice], error: { message: 'private' } }],
    ['OpenAI', { choices: [{ ...choice, finish_reason: 'content_filter' }] }],
    ['Responses', { output, status: 'failed' }],
    ['Responses', { output, status: 'in_progress' }],
    ['Responses', { output, status: 'incomplete', incomplete_details: { reason: 'content_filter' } }],
    ['Cloudflare', { success: false, result: { response: 'partial' } }],
    ['Anthropic', { stop_reason: 'refusal', content: [{type: 'text', text: 'partial'}] }],
  ]) {
    body = response
    await assert.rejects(cloud({type, model:'@cf/test', url:'a'.repeat(32)}, {prompt:'test'}, ''),
      {message:'Провайдер не завершил ответ'})
  }
})

test('Responses accepts progress, keeps final counters and marks token-limited text', async () => {
  for (const status of ['completed', 'incomplete']) {
    const bytes = Buffer.from([
      { type:'response.created', response:{status:'in_progress'} },
      { type:'response.output_text.delta', delta:'ok' },
      { type:'response.'+status, response:{status, usage:{input_tokens:5, output_tokens:1}} },
    ].map(row => 'data: '+JSON.stringify(row)+'\n\n').join(''))
    assert.deepEqual(await readEvents([bytes], 'CustomResponses', () => {}),
      {text:'ok', input:5, output:1, cut:status === 'incomplete'})
  }
})

test('explicit stream failures override earlier text and terminal markers', async () => {
  const chat = { choices: [{ delta: { content: 'partial' } }] }
  const delta = { type: 'response.output_text.delta', delta: 'partial' }
  for (const [type, start, end] of [
    ['OpenAI', chat, {choices:[{finish_reason:'content_filter'}]}],
    ['Responses', delta, {type:'response.cancelled'}],
    ['Responses', delta, {type:'response.completed', response:{status:'failed'}}],
    ['Responses', delta, {type:'response.completed', response:{error:{message:'private'}}}],
    ['Anthropic', {type:'content_block_delta', delta:{type:'text_delta', text:'partial'}},
      {type:'message_delta', delta:{stop_reason:'refusal'}}],
  ]) {
    const bytes = Buffer.from([start, end, {type:'message_stop'}]
      .map(row => 'data: '+JSON.stringify(row)+'\n\n').join('')+'data: [DONE]\n\n')
    await assert.rejects(readEvents([bytes], type, () => {}), {message:'Провайдер не завершил ответ'})
  }
})

test('byte-split SSE handles messages, responses and chat without private deltas', async () => {
  const events = (...rows) => Array.from(Buffer.from(rows.map(row =>
    'data: ' + JSON.stringify(row) + '\r\n\r\n').join('')), byte => Uint8Array.of(byte))
  const preview = []
  const message = await readEvents(events(
    { type: 'message_start', message: { usage: { input_tokens: 4 } } },
    { type: 'content_block_delta', delta: { type: 'thinking_delta', text: 'private' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Ёж' } },
    { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 2 } },
    { type: 'message_stop' }), 'Anthropic', x => preview.push(x))
  assert.deepEqual(preview, ['Ёж'])
  assert.deepEqual(message, { text: 'Ёж', input: 4, output: 2, cut: true })
  const delta = { type: 'response.output_text.delta', delta: 'ok' }
  const response = await readEvents(events(delta, { type: 'response.completed',
    response: { usage: { output_tokens: 1 } } }), 'Responses', () => {})
  assert.equal(response.output, 1)
  await assert.rejects(readEvents(events(delta), 'Responses', () => {}), /прерван/)
  await assert.rejects(readEvents(events({ error: 'private' }), 'OpenAI', () => {}), /Ошибка потока/)
  await assert.rejects(readEvents([Buffer.alloc(1048577)], 'OpenAI', () => {}), /1 MiB/)
})
