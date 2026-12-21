import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { quoteFromRequest } from './quote-request.mjs'

function toolsCall(script, tool, env, inputs) {
  const requests = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    ...inputs.map((args, index) => ({ id: index + 3, method: 'tools/call',
      params: { name: tool, arguments: args } })),
  ]
  const child = spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url))], {
    env: { ...process.env, ...env }, encoding: 'utf8', timeout: 5000,
    input: requests.map(request => JSON.stringify({ jsonrpc: '2.0', ...request })).join('\n') + '\n',
  })
  assert.equal(child.status, 0, child.stderr || String(child.error))
  const [init, list, ...responses] = child.stdout.trim().split('\n').map(JSON.parse)
  assert.equal(init.result.protocolVersion, '2025-11-25')
  assert.deepEqual(list.result.tools.map(item => item.name), [tool])
  return responses.map(({ result }) => ({ error: result.isError, payload: JSON.parse(result.content[0].text) }))
}

const temp = realpathSync(tmpdir())
const root = mkdtempSync(join(temp, 'dispatch-mcp-ollama-'))
const cpuOnly = process.argv.includes('--cpu')
try {
  const fixture = join(root, 'collection.json')
  writeFileSync(fixture, JSON.stringify([
    { id: 'REQ42', title: 'Synthetic purchase request', text: 'REQ42: Please quote 2 units of part number PART42.' },
  ]))
  const dbPath = join(root, 'catalog.db')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec("CREATE TABLE inventory (sku TEXT PRIMARY KEY, kopecks INTEGER);" +
      "INSERT INTO inventory VALUES ('PART42', 1050);" +
      "CREATE TABLE private_inventory (sku TEXT, kopecks INTEGER);" +
      "INSERT INTO private_inventory VALUES ('PART42', 1)")
  } finally {
    db.close()
  }
  const [document, blockedDocument] = toolsCall('document-mcp.mjs', 'document_search',
    { DOCUMENT_MCP_COLLECTION: fixture }, [{ query: 'REQ42' }, { query: 'REQ42', path: 'other.txt' }])
  const [price, blockedData] = toolsCall('database-mcp.mjs', 'dataset_lookup', {
    DATABASE_MCP_FILE: dbPath,
    DATABASE_MCP_DATASETS: JSON.stringify({ stock: { table: 'inventory', key: 'sku', columns: ['kopecks'] } }),
  }, [{ dataset: 'stock', value: 'PART42' }, { dataset: 'private_inventory', value: 'PART42' }])
  assert.equal(blockedDocument.error, true)
  assert.equal(blockedData.error, true)
  assert.equal(document.error, false)
  assert.equal(price.error, false)
  const [source] = document.payload.matches
  assert.equal(source.id, 'REQ42')
  assert.deepEqual(price.payload.rows, [{ kopecks: '1050' }])

  const started = performance.now()
  let generation
  const result = await quoteFromRequest({ PART42: Number(price.payload.rows[0].kopecks) }, source.excerpt,
    async (url, options) => {
      if (cpuOnly) {
        const request = JSON.parse(options.body)
        request.options.num_gpu = 0
        options = { ...options, body: JSON.stringify(request) }
      }
      const response = await fetch(url, options)
      if (response.ok) {
        const { model, prompt_eval_count, eval_count } = await response.clone().json()
        generation = { model, promptTokens: prompt_eval_count, responseTokens: eval_count }
      }
      return response
    }, 240_000)
  assert.equal(generation.model, 'qwen2.5-coder:7b')
  assert.deepEqual(result, { status: 'draft', currency: 'RUB', totalKopecks: '2100',
    lines: [{ sku: 'PART42', quantity: 2, subtotalKopecks: '2100' }] })
  console.log(JSON.stringify({ result, generation, cpuOnly, modelCallMs: Math.round(performance.now() - started),
    rejectedDocumentRequest: blockedDocument.error, rejectedDataset: blockedData.error }))
} finally {
  if (dirname(realpathSync(root)) === temp) rmSync(root, { recursive: true, force: true })
}
