import { readFileSync, statSync } from 'node:fs'
import { serveTools } from './readonly-mcp.mjs'

const tools = {
  document_search: {
    name: 'document_search',
    description: 'Find literal text in the operator-approved local document collection',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: 'object', additionalProperties: false, required: ['query'],
      properties: { query: { type: 'string', minLength: 1, maxLength: 100 } } },
  },
}

function loadCollection(file) {
  const stat = statSync(file)
  if (!stat.isFile() || stat.size > 1024 * 1024) throw Error()
  const collection = JSON.parse(readFileSync(file, 'utf8'))
  if (!Array.isArray(collection) || collection.length > 200) throw Error()
  const seen = new Set()
  for (const doc of collection) {
    if (!doc || typeof doc.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(doc.id) || seen.has(doc.id) ||
        typeof doc.title !== 'string' || doc.title.length > 150 ||
        typeof doc.text !== 'string' || doc.text.length > 32_000) throw Error()
    seen.add(doc.id)
  }
  return collection
}

function search(input, collection) {
  if (!input || Object.keys(input).length !== 1 || typeof input.query !== 'string' || input.query.length > 100)
    throw Error()
  const query = input.query.trim().toLowerCase()
  if (!query) throw Error()
  const matches = []
  for (const doc of collection) {
    const lines = doc.text.split(/\r?\n/)
    for (const [index, line] of lines.entries()) {
      const position = line.toLowerCase().indexOf(query)
      if (position === -1) continue
      if (matches.length === 10) return { matches, truncated: true }
      const start = Math.max(0, position - 100)
      matches.push({ id: doc.id, title: doc.title, line: index + 1, excerpt: line.slice(start, start + 350) })
    }
  }
  return { matches, truncated: false }
}

let collection
try {
  collection = loadCollection(process.env.DOCUMENT_MCP_COLLECTION)
} catch {
  process.stderr.write('Document MCP requires a valid approved collection.\n')
  process.exit(1)
}

await serveTools({ serverName: 'dispatch-document', auditEvent: 'document_mcp_tool', tools,
  allowed: new Set(['document_search']), callTool: (_name, input) => search(input, collection) })
