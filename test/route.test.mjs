import { test } from 'node:test'
import assert from 'node:assert/strict'
import { routeQuote } from '../quote-route.mjs'

test('invalid quote lines bypass inference and heavy models require headroom', () => {
  const route = (sku, quantity, ram = 0) =>
    routeQuote({ A: 125 }, { sku, quantity }, ram, 'small')
  assert.equal(route('X', 30).action, 'clarify')
  assert.equal(route('A', 0).action, 'clarify')
  assert.equal(route('A', 30).model, 'small')
  assert.equal(route('A', 30, 24 * 1024 ** 3).model, 'devstral-small-2:24b')
})

test('compact profile defers under memory pressure and switches at 25 units', () => {
  const choose = (quantity, gib) =>
    routeQuote(
      { A: 1 },
      { sku: 'A', quantity },
      gib * 1024 ** 3,
      'small',
      'compact',
    )
  assert.equal(choose(25, 0).action, 'defer')
  assert.equal(choose(25, 1).model, 'qwen2.5:0.5b')
  assert.equal(choose(24, 3).model, 'qwen2.5:0.5b')
  assert.equal(choose(25, 3).model, 'qwen2.5-coder:1.5b')
})
