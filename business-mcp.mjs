import { readFileSync, statSync } from 'node:fs'
import { serveTools } from './readonly-mcp.mjs'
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

await serveTools({ serverName: 'dispatch-business', auditEvent: 'business_mcp_tool', tools, allowed,
  callTool: (name, input) => callTool(name, input, catalog) })
