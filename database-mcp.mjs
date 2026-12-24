import { DatabaseSync } from 'node:sqlite'
import { serveTools } from './readonly-mcp.mjs'

const identifier = /^[A-Za-z][A-Za-z0-9_]{0,62}$/
const quote = name => `"${name}"`
const tools = {
  dataset_lookup: {
    name: 'dataset_lookup',
    description: 'Look up approved columns in a local read-only dataset by its configured key',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: 'object', additionalProperties: false, required: ['dataset', 'value'],
      properties: { dataset: { type: 'string', pattern: identifier.source },
        value: { type: 'string', maxLength: 256, minLength: 1 } } },
  },
}

function configuredQueries(db, config) {
  const policy = JSON.parse(config)
  if (!policy || Array.isArray(policy) || typeof policy !== 'object') throw Error()
  const entries = Object.entries(policy)
  if (entries.length === 0 || entries.length > 25) throw Error()
  const queries = new Map()
  const findTable = db.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name = ?")
  const listColumns = db.prepare("SELECT name FROM pragma_table_xinfo(?, 'main') WHERE hidden = 0")
  for (const [dataset, { table, key, columns }] of entries) {
    if (![dataset, table, key].every(name => typeof name === 'string' && identifier.test(name)) ||
        table.toLowerCase().startsWith('sqlite_') || !findTable.get(table) ||
        !Array.isArray(columns) || columns.length === 0 || columns.length > 12 ||
        new Set(columns).size !== columns.length ||
        !columns.every(name => typeof name === 'string' && identifier.test(name))) throw Error()
    const actualColumns = new Set(listColumns.all(table).map(column => column.name))
    if (![key, ...columns].every(name => actualColumns.has(name))) throw Error()
    const projection = columns.map(name => `substr(CAST(${quote(name)} AS TEXT), 1, 513) AS ${quote(name)}`).join(', ')
    queries.set(dataset, db.prepare(`SELECT ${projection} FROM main.${quote(table)} WHERE ${quote(key)} = ? LIMIT 21`))
  }
  return queries
}

function lookup(input, queries) {
  if (!input || Object.keys(input).length !== 2 || typeof input.value !== 'string' ||
      input.value.length < 1 || input.value.length > 256 || !queries.has(input.dataset)) throw Error()
  const found = queries.get(input.dataset).all(input.value)
  const rows = found.slice(0, 20)
  let truncated = found.length > rows.length
  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      if (value === null) continue
      const points = Array.from(value)
      if (points.length > 512) {
        row[key] = points.slice(0, 512).join('')
        truncated = true
      }
    }
  }
  return { rows, truncated }
}

let db, queries
try {
  db = new DatabaseSync(process.env.DATABASE_MCP_FILE, { readOnly: true, allowExtension: false, timeout: 1000 })
  db.exec('PRAGMA trusted_schema = OFF')
  queries = configuredQueries(db, process.env.DATABASE_MCP_DATASETS)
} catch {
  process.stderr.write('Database MCP requires a valid read-only database and dataset policy.\n')
  process.exit(1)
}

try {
  await serveTools({ serverName: 'dispatch-database', auditEvent: 'database_mcp_tool', tools,
    allowed: new Set(['dataset_lookup']), callTool: (_name, input) => lookup(input, queries) })
} finally {
  db.close()
}
