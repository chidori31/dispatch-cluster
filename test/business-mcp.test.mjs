import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

function call(t, tools) {
  const folder = mkdtempSync(join(tmpdir(), 'business-mcp-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'catalog.json')
  writeFileSync(file, JSON.stringify({ SKU42: 12505 }))
  const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params })
  const input = [
    rpc(1, 'initialize', { protocolVersion: '2025-11-25' }),
    rpc(undefined, 'notifications/initialized'),
    rpc(2, 'tools/list'),
    rpc(3, 'tools/call', { name: 'catalog_get', arguments: { sku: 'SKU42' } }),
    rpc(4, 'tools/call', { name: 'quote_draft', arguments: { items: [{ sku: 'SKU42', quantity: 3 }] } }),
    rpc(5, 'tools/call', { name: 'catalog_get', arguments: { sku: 'SKU42', path: 'private' } }),
    rpc(6, 'tools/call', { name: 'quote_draft', arguments: { items: [{ sku: 'SKU42', quantity: 3, price: 1 }] } }),
  ].map(JSON.stringify).join('\n') + '\n'
  const child = spawnSync(process.execPath, ['business-mcp.mjs'], {
    env: { ...process.env, BUSINESS_MCP_CATALOG: file, BUSINESS_MCP_TOOLS: tools },
    input, encoding: 'utf8', timeout: 5000,
  })
  assert.equal(child.status, 0, child.stderr)
  assert.ok(!child.stderr.includes('SKU42') && !child.stderr.includes('12505'))
  const [, listed, lookup, draft, invalid, injected] = child.stdout.trim().split('\n').map(JSON.parse)
  return { listed: listed.result.tools.map(tool => tool.name),
    lookup: JSON.parse(lookup.result.content[0].text), draft: draft.result,
    invalid: invalid.result, injected: injected.result, audit: child.stderr.trim().split('\n').map(JSON.parse) }
}

test('Business MCP quotes with trusted unit price and validates unexpected properties', t => {
  const result = call(t, 'catalog_get,quote_draft')
  assert.deepEqual(result.listed, ['catalog_get', 'quote_draft'])
  assert.deepEqual(result.lookup, { sku: 'SKU42', priceKopecks: '12505', currency: 'RUB' })
  assert.equal(JSON.parse(result.draft.content[0].text).totalKopecks, '37515')
  assert.equal(result.invalid.isError, true)
  assert.equal(result.injected.isError, true)
  assert.deepEqual(result.audit.map(entry => entry.outcome), ['ok', 'ok', 'invalid', 'invalid'])
})

test('Business MCP omits denied tools and rejects direct invocation', t => {
  const result = call(t, 'catalog_get')
  assert.deepEqual(result.listed, ['catalog_get'])
  assert.equal(result.draft.isError, true)
  assert.equal(result.audit[1].outcome, 'denied')
})
