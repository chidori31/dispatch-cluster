import { nodeLoop } from './node.mjs'
import { readFileSync } from 'node:fs'
const { host, key } = JSON.parse(
  readFileSync('worker.json', 'utf8').replace(/^\uFEFF/, ''),
)
const u = new URL(host)
if (!(
  (u.protocol === 'https:' && u.hostname.endsWith('.ts.net')) ||
  (u.protocol === 'http:' && u.hostname === '127.0.0.1')
))
  throw Error('Use https://titan.YOUR-TAILNET.ts.net')
async function post(op, b) {
  const r = await fetch(u.origin + '/node', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
    body: JSON.stringify({ ...b, op }),
  })
  if (!r.ok) throw Error('Connection failed')
  return await r.json()
}
console.log('NOMAD → ' + u.origin)
nodeLoop(
  (b) => post('beat', b),
  (b) => post('finish', b),
  'mining.json',
)
