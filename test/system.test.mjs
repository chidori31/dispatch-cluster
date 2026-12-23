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
    for (const target of [id, 'team', 'lead', 'codex']) {
      await assert.rejects(send({ op: 'submit', target, task: 'local only', confidential: true }))
    }
    await assert.rejects(mcp({ op: 'submit', target: id, task: 'local only', confidential: true }))
    assert.equal(calls, 0)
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
    await send({ op: 'profile', name: 'TITAN', mode: 'CLIENT' })
    const privateAgent = await send({ op: 'agent', agent: {
      type: 'Ollama', node: 'AUTO', model: 'q:1', name: 'local', role: 'review', enabled: true,
    } })
    const privateJob = await send({ op: 'submit', target: privateAgent.id, confidential: true, task: 'private fixture' })
    await stop()
    await start()
    const restored = (await send()).jobs.find(row => row.id === privateJob.ids[0])
    assert.equal(restored.confidential, true)
    assert.equal(restored.state, 'queued')
    assert.equal((await beat()).task, undefined)
    await assert.rejects(mcp({ op: 'read', id: restored.id }))
    await assert.rejects(send({ op: 'approve', id: restored.id }))
    await send({ op: 'cancel', id: restored.id })
    await send({ op: 'pair' })
    await assert.rejects(beat())
  } finally {
    if (proc.exitCode === null) await stop()
    fake.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('approved SSE shows interim text, drops broken previews and saves completed text', { timeout: 20000 }, async t => {
  const home = mkdtempSync(resolve('.test-'))
  let active, requests = 0
  const fake = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const data = JSON.parse(raw)
    requests++
    if (!data.stream) return res.writeHead(400).end()
    active = res
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write(': heartbeat\r\n\r\ndata: {"choices":[{"delta":{"content":"Привет","reasoning_content":"private"}}]}\r\n\r\n')
  }).listen(0, '127.0.0.1')
  await once(fake, 'listening')
  const port = 48000 + Math.floor(Math.random() * 1000)
  let proc, key
  async function start() {
    proc = spawn(process.execPath, ['server.mjs'], {
      env: { ...process.env, DISPATCH_PORT: String(port), DISPATCH_HOME: home,
        DISPATCH_HTTP_DAILY_LIMIT: '2', DISPATCH_SSE: '1' },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    key = (await once(proc.stdout, 'data'))[0].toString().trim().split('#').at(-1)
  }
  async function stop() {
    if (proc?.exitCode === null && !proc.killed) {
      proc.kill()
      await once(proc, 'exit')
    }
  }
  t.after(async () => {
    fake.closeAllConnections()
    fake.close()
    await stop()
    rmSync(home, { recursive: true, force: true })
  })
  async function send(b) {
    const r = await fetch('http://127.0.0.1:' + port + (b ? '/action' : '/state'), {
      method: b ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + key },
      body: JSON.stringify(b),
    })
    assert.equal(r.status, 200)
    return r.json()
  }
  const plans = []
  async function waitFor(state) {
    for (let i = 0; i < 100; i++) {
      const job = (await send()).jobs.find(j => j.id === plans.at(-1))
      if (job.state === state && (state !== 'running' || job.answer)) return job
      await delay(30)
    }
    assert.fail('missing state ' + state)
  }
  await start()
  const { id } = await send({ op: 'agent', agent: { name: 'stream', type: 'Compatible',
    model: 'test', role: 'lead', enabled: true, url: 'http://127.0.0.1:' + fake.address().port } })
  await send({ op: 'lead', id })
  for (const complete of [false, true]) {
    const { ids } = await send({ op: 'submit', target: 'lead', task: 'hello' })
    await send({ op: 'approve', id: ids[0] })
    plans.push(ids[0])
    assert.equal((await waitFor('running')).answer, 'Привет')
    if (!complete) {
      active.end()
      assert.ok(!(await waitFor('error')).answer)
      assert.equal((await send()).jobs.length, 1)
    } else {
      active.end('data: {"choices":[{"delta":{"content":"!"}}]}\n\ndata: [DONE]\n\n')
      assert.equal((await waitFor('done')).answer, 'Привет!')
    }
  }
  await stop()
  await start()
  const jobs = (await send()).jobs
  assert.equal(jobs.find(j => j.id === plans[1]).answer, 'Привет!')
  assert.ok(!jobs.find(j => j.id === plans[0]).answer)
  assert.equal(requests, 2)
})
