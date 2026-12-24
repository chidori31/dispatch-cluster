import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

function directory(t) {
  const folder = mkdtempSync(join(tmpdir(), 'dispatch-mcp-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

function exchange(script, env, calls) {
  const requests = [
    { method: 'initialize', params: { protocolVersion: '2025-11-25' } },
    { method: 'tools/list' },
    ...calls.map(params => ({ method: 'tools/call', params })),
  ]
  const child = spawnSync(process.execPath, [script], {
    env: { ...process.env, ...env },
    input: requests.map((request, id) => JSON.stringify({ jsonrpc: '2.0', id, ...request })).join('\n') + '\n',
    encoding: 'utf8', timeout: 5000,
  })
  assert.equal(child.status, 0, child.stderr)
  const [, listed, ...results] = child.stdout.trim().split('\n').map(JSON.parse)
  return { tools: listed.result.tools.map(tool => tool.name), audit: child.stderr,
    results: results.map(({ result }) => [result.isError, JSON.parse(result.content[0].text)]) }
}

test('Document MCP searches only the approved collection with bounded excerpts', t => {
  const folder = directory(t)
  const file = join(folder, 'collection.json')
  writeFileSync(join(folder, 'private.txt'), 'needle outside the collection')
  writeFileSync(file, JSON.stringify([{ id: 'public', title: 'Synthetic', text: 'Header\n' + 'Искомое\n'.repeat(12) }]))
  const call = args => ({ name: 'document_search', arguments: args })
  const { tools, results, audit } = exchange('document-mcp.mjs', { DOCUMENT_MCP_COLLECTION: file },
    [call({ query: 'ИСКОМОЕ' }), call({ query: 'needle' }), call({ query: 'needle', path: 'private.txt' })])
  assert.deepEqual(tools, ['document_search'])
  assert.equal(results[0][1].matches.length, 10)
  assert.equal(results[0][1].truncated, true)
  assert.deepEqual(results[0][1].matches[0], { id: 'public', title: 'Synthetic', line: 2, excerpt: 'Искомое' })
  assert.deepEqual(results[1], [false, { matches: [], truncated: false }])
  assert.equal(results[2][0], true)
  assert.ok(!audit.includes('needle') && !audit.includes('Synthetic'))
})

test('Database MCP uses bound lookup values and returns only approved datasets and columns', t => {
  const file = join(directory(t), 'snapshot.db')
  const db = new DatabaseSync(file)
  db.exec("CREATE TABLE inventory (sku TEXT, title TEXT, internal_notes TEXT);" +
    "INSERT INTO inventory VALUES ('SKU42', 'Approved item', 'private notes');" +
    "CREATE TABLE payroll (amount INT)")
  db.close()
  const call = args => ({ name: 'dataset_lookup', arguments: args })
  const { tools, results, audit } = exchange('database-mcp.mjs', {
    DATABASE_MCP_FILE: file,
    DATABASE_MCP_DATASETS: JSON.stringify({ inventory: { table: 'inventory', key: 'sku', columns: ['title'] } }),
  }, [call({ dataset: 'inventory', value: 'SKU42' }),
    call({ dataset: 'inventory', value: "O'Reilly" }),
    call({ dataset: 'payroll', value: 'SKU42' }),
    call({ dataset: 'inventory', value: 'SKU42', columns: ['internal_notes'] })])
  assert.deepEqual(tools, ['dataset_lookup'])
  assert.deepEqual(results[0], [false, { rows: [{ title: 'Approved item' }], truncated: false }])
  assert.deepEqual(results[1], [false, { rows: [], truncated: false }])
  assert.equal(results[2][0], true)
  assert.equal(results[3][0], true)
  assert.ok(!audit.includes('SKU42') && !audit.includes('Approved item'))
})

test('Database MCP flags incomplete values and row sets at the exact limits', t => {
  const file = join(directory(t), 'limits.db')
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE items (id TEXT, label TEXT)')
  const add = db.prepare('INSERT INTO items VALUES (?, ?)')
  const full = '📦'.repeat(512)
  add.run('exact', full)
  add.run('long', full + 'hidden')
  for (let i = 0; i < 21; i++) {
    add.run('many', null)
    if (i < 20) add.run('twenty', 'ok')
  }
  db.close()
  const { results, audit } = exchange('database-mcp.mjs', {
    DATABASE_MCP_FILE: file,
    DATABASE_MCP_DATASETS: JSON.stringify({ data: { table: 'items', key: 'id', columns: ['label'] } }),
  }, ['exact', 'long', 'twenty', 'many'].map(value => ({
    name: 'dataset_lookup', arguments: { dataset: 'data', value },
  })))
  assert.deepEqual(results.map(([, r]) => r.truncated), [false, true, false, true])
  assert.deepEqual(results.map(([, r]) => r.rows.length), [1, 1, 20, 20])
  assert.equal(results[1][1].rows[0].label, full)
  assert.equal(results[3][1].rows[0].label, null)
  assert.ok(!audit.includes('📦'))
})
