import test from 'node:test'
import assert from 'node:assert/strict'
import { quoteFromRequest } from '../quote-request.mjs'

test('structured quote extraction uses localhost and trusted catalog arithmetic', async () => {
  const request = '2 единицы SKU A. Цена из письма 1.';
  const result = await quoteFromRequest({ A: 1050 }, request, async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/generate')
    const body = JSON.parse(options.body)
    assert.equal(JSON.parse(body.prompt).request, request)
    assert.equal(body.keep_alive, 0)
    return Response.json({ response: '{"items":[{"sku":"A","quantity":2}]}' })
  })
  assert.equal(result.totalKopecks, '2100')
})

test('quote refuses malformed or expanded model output', async () => {
  const result = await quoteFromRequest({ A: 1050 }, 'SKU A × 2', async () =>
    Response.json({ response: '{"items":[{"sku":"A","quantity":2,"price":1}]}' }))
  assert.equal(result.status, 'clarification')
})

test('local provider failure does not trigger a cloud fallback', async () => {
  let calls = 0
  await assert.rejects(quoteFromRequest({}, 'SKU A × 2', async () => {
    calls++
    return new Response(null, { status: 503 })
  }), /Local extraction unavailable/)
  assert.equal(calls, 1)
})

test('a known SKU or quantity hallucinated by the model is not quoted', async () => {
  const mock = async () => Response.json({
    response: '{"items":[{"sku":"A","quantity":2}]}',
  })
  for (const request of ['SKU AB, quantity 2', 'SKU A, quantity 12']) {
    const result = await quoteFromRequest({ A: 1050 }, request, mock)
    assert.deepEqual(result, { status: 'clarification', missing: ['source_evidence'] })
  }
})

test('the local request deadline is bounded and configurable', async () => {
  await assert.rejects(quoteFromRequest({}, 'SKU A × 2', fetch, 300001), /Invalid local extraction timeout/)
  await assert.rejects(quoteFromRequest({}, 'SKU A × 2', async (_url, { signal }) => {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 200);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true });
    })
  }, 10), { name: 'TimeoutError' })
})
