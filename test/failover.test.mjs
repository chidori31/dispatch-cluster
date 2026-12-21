import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { generate } from '../providers.mjs'

test(
  'Ollama outage and expired remote lease move AUTO to local worker',
  { skip: process.env.RUN_OLLAMA_FAILOVER !== '1', timeout: 220000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'dispatch-failover-'))
    const proc = fork('server.mjs', [], {
      silent: true,
      env: {
        ...process.env,
        DISPATCH_HOME: home,
        DISPATCH_PORT: '0',
        DISPATCH_OLLAMA_CPU: '1',
      },
    })
    try {
      const [{ url }] = await once(proc, 'message')
      const endpoint = new URL(url)
      const send = async (
        body,
        key = endpoint.hash.slice(1),
        path = body ? '/action' : '/state',
      ) => {
        const r = await fetch(endpoint.origin + path, {
          method: body ? 'POST' : 'GET',
          headers: { Authorization: 'Bearer ' + key },
          body: JSON.stringify(body),
        })
        assert.equal(r.status, 200)
        return r.json()
      }
      const profile = (name, mode) => send({ op: 'profile', name, mode })
      const { key } = await send({ op: 'pair' })
      const model = 'qwen2.5-coder:1.5b'
      const beat = () =>
        send({ op: 'beat', tags: [model], stats: { free: 6 } }, key, '/node')
      const finish = (token, extra) =>
        send({ op: 'finish', token, ...extra }, key, '/node')
      await profile('NOMAD', 'FULL')
      const { id: target } = await send({
        op: 'agent',
        agent: {
          name: 'Local',
          role: 'review',
          type: 'Ollama',
          model,
          node: 'AUTO',
          priority: 80,
          enabled: true,
          ctx: 2048,
          think: 'off',
          maxOutput: 128,
        },
      })
      await profile('TITAN', 'CLIENT')
      const privateId = (await send({ op: 'submit', target, confidential: true,
        task: 'Reply with the single word READY.' })).ids[0]
      assert.equal((await beat()).task, undefined)
      await profile('TITAN', 'FULL')
      const deadline = Date.now() + 70000
      let privateJob
      do {
        assert.equal((await beat()).task, undefined)
        privateJob = (await send()).jobs.find(j => j.id === privateId)
        if (privateJob.state === 'done') break
        await wait(500)
      } while (Date.now() < deadline)
      assert.equal(privateJob.on, 'TITAN')
      assert.equal(privateJob.state, 'done')
      for (const target of ['team', 'lead', 'codex']) {
        const denied = await fetch(endpoint.origin + '/action', {
          method: 'POST', headers: { Authorization: 'Bearer ' + endpoint.hash.slice(1) },
          body: JSON.stringify({ op: 'submit', target, task: 'continue',
            parent: privateId, confidential: false }),
        })
        assert.equal(denied.ok, false)
      }
      assert.equal((await send()).jobs.length, 1)
      for (const fault of ['model', 'disconnect']) {
        await profile('TITAN', 'CLIENT')
        const {
          ids: [id],
        } = await send({
          op: 'submit',
          target,
          task: 'Reply with the single word READY.',
        })
        const read = async () => (await send()).jobs.find((j) => j.id === id)
        const { task } = await beat()
        assert.equal((await read()).on, 'NOMAD')
        if (fault === 'model') {
          // Emulate stale inventory by sending the request to a non-installed model.
          await assert.rejects(
            generate(
              { ...task, model: 'dispatch-missing-test:0' },
              AbortSignal.timeout(10000),
              () => {},
            ),
            /Ollama HTTP 404/,
          )
          assert.equal(
            (await finish(task.token, { error: 'Ollama HTTP 404' })).accepted,
            true,
          )
          assert.equal((await read()).state, 'queued')
          assert.equal((await beat()).task, undefined)
        }
        await profile('TITAN', 'FULL')
        const until = Date.now() + 70000
        let row
        while (Date.now() < until) {
          row = await read()
          if (['done', 'error', 'cancelled'].includes(row.state)) break
          await wait(500)
        }
        console.log(
          fault,
          row.state,
          row.on,
          row.retries,
          row.lastFailure?.reason,
        )
        assert.equal(row.state, 'done')
        assert.equal(row.on, 'TITAN')
        assert.equal(row.retries, 1)
        assert.match(row.answer, /READY/i)
        assert.equal(
          (await finish(task.token, { text: 'late' })).accepted,
          false,
        )
        assert.equal((await read()).answer, row.answer)
      }
      await profile('TITAN', 'CLIENT')
      const {
        ids: [bounded],
      } = await send({ op: 'submit', target, task: 'Bounded retry check' })
      for (let attempt = 0; attempt < 4; attempt++) {
        const { task } = await beat()
        assert.ok(task)
        const result = await finish(task.token, { error: 'Ollama HTTP 503' })
        assert(result.accepted)
        const row = (await send()).jobs.find((j) => j.id === bounded)
        assert.equal(row.retries, Math.min(attempt + 1, 3))
        if (attempt < 3) {
          assert.equal(row.state, 'queued')
          assert.equal((await beat()).task, undefined)
          await wait(Math.max(0, row.retryAfter - Date.now() + 100))
        } else {
          assert.equal(row.state, 'error')
          assert.equal((await beat()).task, undefined)
        }
      }
      console.log('retry cap passed: initial request plus three retries')
    } finally {
      if (proc.exitCode === null) {
        const exited = once(proc, 'exit')
        proc.kill()
        await exited
      }
      rmSync(home, { recursive: true, force: true })
    }
  },
)
