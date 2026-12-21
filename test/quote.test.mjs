import test from 'node:test'
import assert from 'node:assert/strict'
import { draftQuote } from '../quote-draft.mjs'

test('quote draft uses exact integer totals from the trusted catalog', () => {
  const result = draftQuote({ A: 19999, B: 801 }, [
    { sku: 'A', quantity: 3, price: 1 }, { sku: 'B', quantity: 2 },
  ])
  assert.equal(result.status, 'draft')
  assert.equal(result.totalKopecks, '61599')
})

test('quote requests clarification instead of drafting incomplete orders', () => {
  assert.deepEqual(draftQuote({}, [{ sku: '__proto__', quantity: 1 }]), {
    status: 'clarification', missing: [1],
  })
  assert.equal(draftQuote({ A: 100 }, [{ sku: 'A', quantity: -1 }]).status, 'clarification')
})
