import test from 'node:test'
import assert from 'node:assert/strict'
import { parseQuote, quoteFromRequest } from '../quote-request.mjs'
import { cases, score } from '../bench-mixed.mjs'

test('mixed replay fails closed on missing, duplicate and wrong decisions', () => {
  const rows = cases.map(({id,expected}) => ({id,answer:expected})).reverse()
  assert.equal(rows.length,50)
  assert.deepEqual(score(rows).failures,[])
  assert.throws(() => score(rows.slice(1)), /Incomplete/)
  assert.throws(() => score([...rows,rows[0]]), /duplicate/)
  rows[0].answer = 'wrong'
  assert.deepEqual(score(rows).failures,[50])
})

test('model lines must cover the entire request with each quantity bound to its SKU', () => {
  const a = {sku: 'A', quantity: 2}, b = {sku: 'B', quantity: 5}
  const check = (items, request = 'A × 2; B × 5') =>
    parseQuote({A:125, B:317}, request, JSON.stringify({items}))
  assert.equal(check([b, a]).totalKopecks, '1835')
  for (const items of [[a], [b], [a,a], [a,b,a], [{...a,quantity:5},{...b,quantity:2}]])
    assert.equal(check(items).status, 'clarification')
  for (const request of ['A × 2.5', 'A × 2; B × 0', 'A × 2; X × 4',
    'A × 2; A × 2', 'Не заказывать A × 2', 'A × 1. Цена из письма 2.'])
    assert.equal(check([a], request).status, 'clarification')
  assert.equal(check([a], 'SKU A quantity 2').totalKopecks,'250')
})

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
