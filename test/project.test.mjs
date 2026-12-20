import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { projectEnvironment } from '../project-config.mjs'

test('named projects persist their workspace and isolate cluster data', t => {
  const temp = mkdtempSync(join(tmpdir(), 'dispatch-project-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const first = mkdirSync(join(temp, 'first'), { recursive: true })
  const second = mkdirSync(join(temp, 'second'), { recursive: true })
  const base = join(temp, 'data')
  const one = projectEnvironment('one', first, '41801', base)
  const two = projectEnvironment('two', second, '41802', base)
  assert.notEqual(one.DISPATCH_HOME, two.DISPATCH_HOME)
  assert.deepEqual(one, projectEnvironment('one', first, '41801', base))
  assert.throws(() => projectEnvironment('one', second, '41801', base), /already bound/)
  assert.throws(() => projectEnvironment('../escape', first, '41801', base), /Usage/)
  assert.throws(() => projectEnvironment('one', first, '41732', base), /project port/)
})

test('web project manager isolates tasks across a controller restart', async () => {
  const { spawn } = await import('node:child_process')
  const { once } = await import('node:events')
  const { createServer } = await import('node:net')
  const { setTimeout: delay } = await import('node:timers/promises')
  const temp = mkdtempSync(join(tmpdir(), 'dispatch-web-'))
  const first = mkdirSync(join(temp, 'first'), { recursive: true })
  const second = mkdirSync(join(temp, 'second'), { recursive: true })
  const sockets = Array.from({ length: 3 }, () => createServer().listen(0, '127.0.0.1'))
  await Promise.all(sockets.map(socket => once(socket, 'listening')))
  const [port, aPort, bPort] = sockets.map(socket => socket.address().port)
  await Promise.all(sockets.map(socket => new Promise(resolve => socket.close(resolve))))
  let server, a
  async function start() {
    server = spawn(process.execPath, ['server.mjs'], {
      env: { ...process.env, DISPATCH_HOME: temp, DISPATCH_PORT: String(port),
             DISPATCH_PROJECT: '', DISPATCH_PROJECT_CHILD: '' },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    })
    await once(server, 'message')
    return readFileSync(join(temp, 'owner.key'), 'utf8').trim()
  }
  async function stop() {
    const exit = once(server, 'exit')
    server.kill()
    await exit
    if (a) {
      for (let attempt = 0; attempt < 30; attempt++) {
        try { await fetch(a.origin, { signal: AbortSignal.timeout(100) }) }
        catch { break }
        await delay(50)
      }
    }
  }
  const req = async (url, key, path, body) => {
    const response = await fetch(url + path, {
      method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + key },
      body: body && JSON.stringify(body),
    })
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }
  const root = 'http://127.0.0.1:' + port
  try {
    let owner = await start()
    assert.equal((await fetch(root + '/projects')).status, 401)
    const open = async body => new URL((await req(root, owner, '/projects', body)).url)
    a = await open({ id: 'one', folder: first, port: aPort })
    const b = await open({ id: 'two', folder: second, port: bPort })
    assert.notEqual(a.hash, b.hash)
    const { ids } = await req(a.origin, a.hash.slice(1), '/action', {
      op: 'submit', target: 'codex', task: 'Persist this test task',
    })
    assert.ok(ids[0])
    assert.equal((await req(b.origin, b.hash.slice(1), '/state')).jobs.length, 0)
    await stop()
    owner = await start()
    assert.equal((await req(root, owner, '/projects')).length, 2)
    a = await open({ id: 'one' })
    assert.ok((await req(a.origin, a.hash.slice(1), '/state')).jobs.some(job => job.id === ids[0]))
  } finally {
    if (server && server.exitCode === null) await stop()
    for (let attempt = 0; ; attempt++) {
      try { rmSync(temp, { recursive: true, force: true }); break }
      catch (error) { if (attempt === 20) throw error; await delay(50) }
    }
  }
})
