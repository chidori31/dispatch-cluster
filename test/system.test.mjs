import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { types, endpoint, packet } from '../providers.mjs'
test('Protocols', () => {
  for (const type of types.filter((t) => !['Codex', 'Ollama'].includes(t))) {
    const a = {
      type,
      model: '@cf/mock',
      url: type === 'Cloudflare' ? 'b'.repeat(32) : 'https://example.org/chat',
    }
    assert(endpoint(a).startsWith('https://'))
    assert(
      JSON.stringify(packet(a, { prompt: 'testPrompt' })).includes(
        'testPrompt',
      ),
    )
  }
  assert.throws(() =>
    endpoint({ type: 'Compatible', url: 'http://example.org/v1' }),
  )
})
test('Cluster: leases, roles, modes, takeover, restart, cloud gate', async () => {
  const home = mkdtempSync(resolve('.test-')),
    port = 43000 + Math.floor(Math.random() * 5000),
    url = 'http://127.0.0.1:' + port
  let calls = 0,
    proc,
    key
  const fake = createServer((q, r) => {
    calls++
    r.writeHead(429)
    r.end()
  }).listen(0, '127.0.0.1')
  async function start() {
    proc = spawn(process.execPath, ['server.mjs'], {
      env: { ...process.env, DISPATCH_PORT: port + '', DISPATCH_HOME: home, DISPATCH_HTTP_DAILY_LIMIT: '1' },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    key = (await once(proc.stdout, 'data'))[0]
      .toString()
      .trim()
      .split('#')
      .at(-1)
  }
  async function stop() {
    proc.kill()
    await once(proc, 'exit')
  }
  const send = async (b, k = key, path = b ? '/action' : '/state') => {
    const r = await fetch(url + path, {
      method: b ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + k },
      body: JSON.stringify(b),
    })
    if (!r.ok) throw Error('HTTP ' + r.status)
    return r.json()
  }
  try {
    await start()
    await assert.rejects(send(null, 'bad'))
    const { key: w } = await send({ op: 'pair' })
    await assert.rejects(send(null, w))
    const beat = (b = {}) =>
      send({ op: 'beat', tags: ['q:1'], stats: { free: 9 }, ...b }, w, '/node')
    const finish = (token, text = 'OK') =>
      send({ op: 'finish', text, token }, w, '/node')
    await send({ op: 'profile', name: 'NOMAD', mode: 'FULL' })
    const add = async (name, priority) =>
      (
        await send({
          op: 'agent',
          agent: {
            name,
            role: 'review',
            type: 'Ollama',
            model: 'q:1',
            node: 'NOMAD',
            priority,
            enabled: true,
            inTeam: true,
            ctx: 4096, think: 'off', maxOutput: 1536,
          },
        })
      ).id
    const low = await add('slow', 5),
      high = await add('urgent', 100)
    const mk = readFileSync(resolve(home, 'mcp.key'), 'utf8')
    const mcp = (b) => send(b, mk, '/mcp')
    assert.equal((await mcp({ op: 'list' })).length, 2)
    const probe = await promisify(execFile)(process.execPath, ['mcp-check.mjs'], {
      env: { ...process.env, DISPATCH_PORT: port + '', DISPATCH_HOME: home },
      timeout: 16000,
    })
    assert.match(probe.stdout, /MCP OK. Agents available: 2/)
    const mid = (await mcp({ op: 'submit', target: high, task: 'test' })).ids[0]
    await finish((await beat()).task.token, 'MCP OK')
    assert.equal((await mcp({ op: 'read', id: mid })).answer, 'MCP OK')
    const follow = (await send({ op: 'submit', target: low, task: 'Fix it', parent: mid })).ids[0]
    const followTask = (await beat()).task
    assert.match(followTask.prompt, /MCP OK/)
    assert.match(followTask.prompt, /Fix it/)
    await finish(followTask.token, 'Fixed')
    assert.equal((await send()).jobs.find(j => j.id === follow).parent, mid)
    const quoteId = (await send({ op: 'quote', target: high,
      task: 'SKU PART42 quantity 2', catalog: { PART42: 1050 } })).ids[0]
    const quoteTask = (await beat()).task
    assert.deepEqual(JSON.parse(quoteTask.prompt).knownSkus, ['PART42'])
    assert.ok(quoteTask.format)
    assert.ok(!quoteTask.prompt.includes('1050'))
    await finish(quoteTask.token, '{"items":[{"sku":"PART42","quantity":2}]}')
    const quote = (await send()).jobs.find(j => j.id === quoteId)
    assert.equal(JSON.parse(quote.answer).totalKopecks, '2100')
    const v1 = quote.quoteVersion
    assert.ok(v1)
    await send({ op: 'quote_approve', id: quoteId, version: v1 })
    const revised = await send({ op: 'quote_revise', id: quoteId, version: v1,
      items: [{ sku: 'PART42', quantity: 3 }] })
    assert.notEqual(revised.version, v1)
    await assert.rejects(send({ op: 'quote_approve', id: quoteId, version: v1 }))
    await assert.rejects(send({ op: 'quote_revise', id: quoteId, version: v1,
      items: [{ sku: 'PART42', quantity: 3 }] }))
    const currentQuote = (await send()).jobs.find(j => j.id === quoteId)
    assert.equal(currentQuote.quoteApproval, undefined)
    assert.equal(JSON.parse(currentQuote.answer).totalKopecks, '3150')
    await send({ op: 'quote_approve', id: quoteId, version: revised.version })
    assert.equal((await send()).jobs.find(j => j.id === quoteId).quoteApproval.version, revised.version)
    await stop()
    await start()
    const persistedQuote = (await send()).jobs.find(j => j.id === quoteId)
    assert.equal(persistedQuote.quoteApproval.version, revised.version)
    await assert.rejects(send({ op: 'quote_approve', id: quoteId, version: v1 }))

    await send({ op: 'clear' })
    await send({ op: 'lead', id: 'owner' })
    await assert.rejects(mcp({ op: 'submit', target: low, task: 'test' }))
    const r = await send({ op: 'submit', target: 'team', task: 'Work' })
    assert.equal(r.ids.length, 2)
    const t = (await beat()).task
    assert.equal(t.think, 'off')
    assert.equal(t.maxOutput, 1536)
    assert.equal(t.ctx, 4096)
    assert.equal(
      (await send()).jobs.find((j) => j.state === 'running').aid,
      high,
    )
    await send({ op: 'mode', mode: 'STOP' })
    assert(!(await finish(t.token)).accepted)
    await send({ op: 'mode', mode: 'GAMING' })
    const t2 = (await beat()).task
    assert(t2.token !== t.token)
    assert((await finish(t2.token)).accepted)
    await stop()
    await start()
    assert.equal((await send()).jobs.length, 2)
    assert((await finish((await beat()).task.token)).accepted)
    const retryId = (await send({ op: 'submit', target: high, task: 'local outage' })).ids[0]
    const beforeFailure = (await beat()).task
    const failed = await send({op:'finish',token:beforeFailure.token,error:'Ollama HTTP 503'},w,'/node')
    assert(failed.accepted)
    assert.equal((await beat()).task, undefined)
    assert.equal((await finish(beforeFailure.token)).accepted,false)
    await stop()
    await start()
    const savedRetry = (await send()).jobs.find(j=>j.id===retryId)
    assert.equal(savedRetry.state,'queued')
    assert.equal(savedRetry.retries,1)
    assert.equal(savedRetry.lastFailure.node,'NOMAD')
    assert.equal(savedRetry.lastFailure.reason,'Ollama HTTP 503')
    await send({op:'cancel',id:retryId})
    assert.equal((await send()).jobs.find(j=>j.id===retryId).state,'cancelled')
    await send({ op: 'block', id: 'codex' })
    await send({ op: 'lead', id: high })
    // A single worker still receives a leader summary.
    await send({ op: 'clear' })
    await send({ op: 'submit', target: 'lead', task: 'single worker' })
    for (let i = 0; i < 3; i++)
      assert((await finish((await beat()).task.token)).accepted)
    assert.equal((await send()).jobs[0].stage, 'summary')
    assert.equal((await send()).jobs[0].state, 'done')
    const third = await add('qa', 7)
    await send({ op: 'submit', target: 'lead', task: 'plan test' })
    for (let i = 0; i < 4; i++)
      assert((await finish((await beat()).task.token)).accepted)
    assert.equal((await send()).jobs[0].stage, 'summary')
    const { id } = await send({
      op: 'agent',
      agent: {
        name: 'mock',
        type: 'Compatible',
        role: 'lead',
        model: 'test',
        enabled: true,
        url: 'http://127.0.0.1:' + fake.address().port + '/chat',
      },
    })
    await send({ op: 'lead', id })
    const { ids } = await send({ op: 'submit', target: 'lead', task: 'hello' })
    assert.equal(calls, 0)
    await send({ op: 'approve', id: ids[0] })
    await delay(400)
    assert.equal(calls, 1)
    assert.equal((await send()).lead, 'owner')
    assert.equal((await send()).jobs[0].state, 'limit')
    await stop()
    await start()
    await send({ op: 'block', id })
    await send({ op: 'lead', id })
    const next = await send({ op: 'submit', target: 'lead', task: 'after restart' })
    await send({ op: 'approve', id: next.ids[0] })
    const limited = (await send()).jobs.find(j => j.id === next.ids[0])
    assert.equal(limited.state, 'limit')
    assert.match(limited.note, /Дневной лимит/)
    assert.equal(calls, 1)
    await send({ op: 'pair' })
    await assert.rejects(beat())
  } finally {
    if (proc.exitCode === null) await stop()
    fake.close()
    rmSync(home, { recursive: true, force: true })
  }
})
