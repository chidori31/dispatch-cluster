import { randomUUID } from 'node:crypto'
import { validUsage } from './http-budget.mjs'

// Called only after owner authentication. Probe storage, never start inference.
export function probe(path, db) {
  if (path === '/health') return { code: 200, status: 'ok' }
  if (path !== '/ready') return null
  try {
    const row = db.prepare(
      "SELECT json_type(body,'$.agents') AS agents, json_type(body,'$.jobs') AS jobs, body -> '$.httpUsage' AS usage FROM state WHERE id=1"
    ).get()
    if (row?.agents === 'array' && row.jobs === 'array' &&
        (row.usage === null || validUsage(JSON.parse(row.usage))))
      return { code: 200, status: 'ready' }
  } catch {
    // Nothing from SQLite (including file names) belongs in a probe response.
  }
  return { code: 503, status: 'not_ready' }
}

const routes = new Set(['/health', '/ready', '/projects', '/state', '/action', '/node', '/mcp'])

export function observeResponse(path, response, log) {
  const requestId = randomUUID()
  const start = performance.now()
  const route = routes.has(path) ? path : 'other'
  response.setHeader('X-Request-ID', requestId)
  if (log) response.once('finish', () => log(JSON.stringify({
    event: 'request', requestId, route, status: response.statusCode,
    elapsedMs: Math.round((performance.now() - start) * 1000) / 1000,
  })))
}
