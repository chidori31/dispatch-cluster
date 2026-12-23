import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reserveRetry, restoreInterrupted, transitionJob } from '../job-recovery.mjs'

function transition(job, state, note) {
  transitionJob(job, state, note, 10, {})
}

test('SQLite restart discards the old lease and preserves the approval version', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-recovery-'))
  const path = join(dir, 'lab.db')
  let db = new DatabaseSync(path)
  try {
    db.exec('CREATE TABLE state(id INTEGER PRIMARY KEY,body TEXT NOT NULL)')
    const jobs = [
      {id:'local', kind:'Ollama', state:'running', lease:'old', deadline:30, retries:2},
      {id:'review', state:'approval', quoteVersion:'version-2'},
    ]
    db.prepare('INSERT INTO state VALUES(1,?)').run(JSON.stringify({jobs}))
    db.close()
    db = new DatabaseSync(path)
    const snapshot = JSON.parse(db.prepare('SELECT body FROM state WHERE id=1').get().body)
    const streams = {local:'partial'}
    restoreInterrupted(snapshot.jobs, (j,s,n) => transitionJob(j,s,n,50,streams), 50)
    assert.deepEqual(streams, {})
    assert.equal(snapshot.jobs[0].state,'queued')
    assert.equal(snapshot.jobs[0].retries,3)
    assert.equal(snapshot.jobs[0].lease,undefined)
    assert.equal(snapshot.jobs[0].deadline,undefined)
    assert.equal(snapshot.jobs[0].changed,50)
    assert.deepEqual(snapshot.jobs[1],jobs[1])
  } finally {
    db.close()
    unlinkSync(path)
    rmdirSync(dir)
  }
})

test('model, lease and restart failures share the persisted limit', () => {
  const task = {kind: 'Ollama', state: 'running', on: 'TITAN', lease: 'old', deadline: 7}
  assert.ok(reserveRetry(task, 'model', 2))
  assert.ok(reserveRetry(task, 'lease', 3))
  const saved = JSON.parse(JSON.stringify(task))
  restoreInterrupted([saved], transition, 4)
  assert.equal(saved.retries, 3)
  assert.equal(saved.state, 'queued')
  assert.equal(saved.lease, undefined)
  saved.state = 'running'
  restoreInterrupted([saved], transition, 5)
  assert.equal(saved.state, 'error')
  assert.equal(saved.retries, 3)
  assert.deepEqual(saved.failureHistory.map(e => e.retry), [1, 2, 3, null])
  assert.deepEqual(saved.failureHistory.map(e => e.cause), ['model', 'lease', 'restart', 'restart'])
})

test('recovery never executes external work or changes approvals and cancellations', () => {
  const external = {state: 'running', kind: 'HTTP'}
  const stable = ['approval','queued','cancelled','done','error','limit'].map(state =>
    Object.freeze({state, kind:'Ollama'}))
  restoreInterrupted([external, ...stable], transition, 6)
  assert.equal(external.state, 'error')
  assert.equal(external.retries, undefined)
})

test('repeated crashes cannot reset attempts, even on legacy jobs', () => {
  let task = {kind: 'Ollama'}
  for (let i=0; i<4; i++) {
    task = JSON.parse(JSON.stringify({...task, state: 'running'}))
    restoreInterrupted([task], transition, i)
    assert.equal(task.state, i < 3 ? 'queued' : 'error')
  }
})
