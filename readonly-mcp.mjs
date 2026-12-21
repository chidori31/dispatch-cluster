import { createInterface } from 'node:readline'

export async function serveTools({ serverName, auditEvent, tools, allowed, callTool }) {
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
        serverInfo: { name: serverName, version: '1.0.0' } }
    } else if (method === 'ping') {
      result = {}
    } else if (!initialized) {
      error = { code: -32000, message: 'Initialize the MCP session first' }
    } else if (method === 'tools/list') {
      result = { tools: [...allowed].map(name => tools[name]) }
    } else if (method === 'tools/call') {
      const name = params?.name
      const known = typeof name === 'string' && Object.hasOwn(tools, name)
      const permission = known && allowed.has(name)
      let outcome = permission ? 'invalid' : 'denied', data
      if (permission) {
        try {
          data = callTool(name, params.arguments)
          outcome = 'ok'
        } catch {
          data = { error: 'Invalid tool arguments' }
        }
      } else data = { error: 'Tool not permitted' }
      process.stderr.write(JSON.stringify({ event: auditEvent,
        tool: known ? name : 'unknown', outcome }) + '\n')
      result = { content: [{ type: 'text', text: JSON.stringify(data) }], isError: outcome !== 'ok' }
    } else {
      error = { code: -32601, message: 'Unknown method' }
    }
    output({ id, result, error })
  }
}
