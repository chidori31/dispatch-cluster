import { readFileSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { draftQuote } from './quote-draft.mjs'

const skuSchema = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' }
const skuPattern = new RegExp(skuSchema.pattern)
const skuValid = value => typeof value === 'string' && skuPattern.test(value)
const tools = {
  catalog_get: {
    name: 'catalog_get',
    description: 'Read one SKU from the operator-selected local catalog',
    inputSchema: { type: 'object', additionalProperties: false, required: ['sku'],
      properties: { sku: skuSchema } },
  },
  quote_draft: {
    name: 'quote_draft',
    description: 'Calculate a local quote draft in kopecks using catalog prices',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['items'],
      properties: { items: { type: 'array', minItems: 1, maxItems: 40, items: {
        type: 'object', additionalProperties: false, required: ['sku', 'quantity'],
        properties: { sku: skuSchema, quantity: { type: 'integer', minimum: 1, maximum: 1000000 } },
      } } },
    },
  },
}
const hasKeys = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key))

function catalogFrom(file) {
  const stat = statSync(file)
  if (!stat.isFile() || stat.size > 64 * 1024) throw Error('Invalid catalog file')
  const catalog = JSON.parse(readFileSync(file, 'utf8'))
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog) ||
      Object.keys(catalog).length > 500 || !Object.entries(catalog).every(
        ([sku, price]) => skuValid(sku) && Number.isSafeInteger(price) && price >= 0,
      )) throw Error('Invalid catalog structure')
  return catalog
}

function callTool(name, input, catalog) {
  if (name === 'catalog_get') {
    if (!hasKeys(input, ['sku']) || !skuValid(input.sku)) throw Error('Invalid SKU')
    return Object.hasOwn(catalog, input.sku)
      ? { sku: input.sku, priceKopecks: String(catalog[input.sku]), currency: 'RUB' }
      : { status: 'not_found' }
  }
  if (!hasKeys(input, ['items']) || !Array.isArray(input.items) ||
      input.items.length < 1 || input.items.length > 40 || input.items.some(item =>
        !hasKeys(item, ['sku', 'quantity']) || !skuValid(item.sku) ||
        !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 1_000_000))
    throw Error('Invalid quote input')
  return draftQuote(catalog, input.items)
}

let catalog
const allowed = new Set((process.env.BUSINESS_MCP_TOOLS ?? 'catalog_get').split(','))
try {
  if ([...allowed].some(name => !Object.hasOwn(tools, name))) throw Error('Invalid tool policy')
  catalog = catalogFrom(process.env.BUSINESS_MCP_CATALOG)
} catch {
  process.stderr.write('Business MCP requires a valid local catalog and tool policy.\n')
  process.exit(1)
}

const output = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
let initialized = false
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let request
  try {
    request = JSON.parse(line)
  } catch {
    output({ id: null, error: { code: -32700, message: 'Parse error' } })
    continue
  }
  if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    output({ id: null, error: { code: -32600, message: 'Invalid request' } })
    continue
  }
  const { id, method, params } = request
  if (id == null) continue
  let result, error
  if (method === 'initialize') {
    initialized = true
    const supported = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
    result = { protocolVersion: supported.includes(params?.protocolVersion)
      ? params.protocolVersion : supported[0], capabilities: { tools: {} },
      serverInfo: { name: 'dispatch-business', version: '1.0.0' } }
  } else if (method === 'ping') {
    result = {}
  } else if (!initialized) {
    error = { code: -32000, message: 'Initialize the MCP session first' }
  } else if (method === 'tools/list') {
    result = { tools: [...allowed].map(name => tools[name]) }
  } else if (method === 'tools/call') {
    const name = params?.name
    const permission = allowed.has(name)
    let outcome = permission ? 'invalid' : 'denied', data
    if (permission) {
      try {
        data = callTool(name, params.arguments, catalog)
        outcome = 'ok'
      } catch {
        data = { error: 'Invalid tool arguments' }
      }
    } else data = { error: 'Tool not permitted' }
    process.stderr.write(JSON.stringify({ event: 'business_mcp_tool',
      tool: Object.hasOwn(tools, name) ? name : 'unknown', outcome }) + '\n')
    result = { content: [{ type: 'text', text: JSON.stringify(data) }], isError: outcome !== 'ok' }
  } else {
    error = { code: -32601, message: 'Unknown method' }
  }
  output({ id, result, error })
}
