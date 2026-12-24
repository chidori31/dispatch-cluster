import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reserveRetry, restoreInterrupted, transitionJob } from '../job-recovery.mjs'
import { EventEmitter } from 'node:events'
import { observeResponse, probe } from '../controller-probes.mjs'
import { budgetView, costPolicy, dailyLimit, reserveHttp } from '../http-budget.mjs'

test('model reservations survive restart and never exceed either daily limit', async () => {
  const policy = costPolicy('100', '{"Compatible":{"small":25,"large":75}}')
  const day = new Date('2027-02-01T23:59:59Z'), next = new Date('2027-02-02T00:00:00Z')
  const agent = {type:'Compatible', model:'small'}
  const state = {}
  const book = () => reserveHttp(state, 10, day, policy, agent)
  const results = await Promise.all(Array.from({length:12}, () => Promise.resolve().then(book)))
  assert.equal(results.filter(r => r === 'reserved').length, 4)
  assert.equal(results.filter(r => r === 'budget').length, 8)
  const restored = JSON.parse(JSON.stringify(state))
  assert.equal(reserveHttp(restored,10,day,policy,agent),'budget')
  assert.deepEqual(budgetView(restored,10,policy,day), {day:'2027-02-01',attempts:4,limit:10,
    dailyMicroUSD:100,reservedMicroUSD:100})
  assert.equal(budgetView(restored,10,policy,next).reservedMicroUSD,0)
  assert.equal(reserveHttp(restored,1,next,policy,{...agent,model:'large'}),'reserved')
  assert.equal(reserveHttp(restored,1,next,policy,agent),'limit')
  assert.equal(restored.httpUsage.reservedMicroUSD,75)
  assert.equal(budgetView(restored,10,policy,day).blocked,true)
})

test('unknown rates, corrupted spend and same-day policy changes do not reset allowance', () => {
  const date = new Date('2027-02-01'), policy = costPolicy('10','{"X":{"m":5}}')
  const state = {}, agent = {type:'X',model:'m'}
  for (const other of [{type:'X',model:'other'},{type:'Y',model:'m'}])
    assert.equal(reserveHttp(state,10,date,policy,other),'unpriced')
  assert.deepEqual(state,{})
  assert.equal(reserveHttp(state,10,date,costPolicy('0','{"X":{"m":1}}'),agent),'budget')
  assert.equal(reserveHttp(state,10,date,policy,agent),'reserved')
  assert.equal(reserveHttp(state,10,date),'reserved')
  assert.equal(reserveHttp(state,10,date,policy,agent),'untracked')
  assert.equal(budgetView(state,Infinity,policy,date).reservedMicroUSD,null)
  for (const bad of [null, -1, 0, '5', 1.1, 2**53]) {
    state.httpUsage.reservedMicroUSD=bad
    assert.equal(reserveHttp(state,10,date,policy,agent),'invalid')
  }
  assert.equal(costPolicy(),undefined)
  assert.equal(reserveHttp({},1,date,costPolicy('10','{"Exa":{"(none)":10}}'),{type:'Exa'}),'reserved')
  for (const limit of ['-2','1.1','9007199254740992',undefined])
    assert.throws(()=>costPolicy(limit,'{}'), /DAILY_MICROUSD/)
  for (const config of ['invalid','null','[]','{"X":[]}', '{"X":{"m":0}}','{"X":{"m":2.5}}'])
    assert.throws(()=>costPolicy('5',config), /RESERVES_JSON/)
})

test('HTTP reservations survive SQLite restart, UTC rollover and clock regression', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-budget-'))
  const path = join(dir, 'lab.db')
  let db = new DatabaseSync(path)
  try {
    const snapshot = {agents:[], jobs:[{kind:'OpenAI', state:'running'}]}
    const before = new Date('2026-12-31T23:59:59Z')
    const after = new Date('2027-01-01T00:00:00Z')
    assert.equal(reserveHttp(snapshot, dailyLimit('0'), before), 'limit')
    assert.equal(reserveHttp(snapshot, dailyLimit('1'), before), 'reserved')
    db.exec('CREATE TABLE state(id INTEGER PRIMARY KEY,body TEXT NOT NULL)')
    db.prepare('INSERT INTO state VALUES(1,?)').run(JSON.stringify(snapshot))
    db.close()
    db = new DatabaseSync(path)
    assert.equal(probe('/ready', db).code, 200)
    const restored = JSON.parse(db.prepare('SELECT body FROM state').get().body)
    restoreInterrupted(restored.jobs, (j,s,n) => transitionJob(j,s,n,50,{}), 50)
    assert.equal(restored.jobs[0].state,'error')
    assert.equal(reserveHttp(restored, 1, before), 'limit')
    assert.equal(reserveHttp(restored, 1, after), 'reserved')
    assert.equal(reserveHttp(restored, 2, before), 'clock')
    assert.deepEqual(restored.httpUsage, {day:'2027-01-01', attempts:1})
    assert.equal(reserveHttp(restored, dailyLimit(undefined), after), 'reserved')
    assert.equal(restored.httpUsage.attempts, 2)
  } finally {
    db.close()
    unlinkSync(path)
    rmdirSync(dir)
  }
})

test('invalid HTTP budgets fail closed without rewriting stored usage', () => {
  for (const value of ['','-1','1.2','1e3','9007199254740992'])
    assert.throws(() => dailyLimit(value), /Invalid DISPATCH_HTTP_DAILY_LIMIT/)
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE state(id INTEGER PRIMARY KEY,body TEXT NOT NULL)')
    const day = '2026-01-01'
    for (const usage of [null, {}, {day:'2026-02-30', attempts:1},
      ...[-1, 0.1, '1', null, 2**53].map(attempts => ({day, attempts}))]) {
      const state = {jobs:[], agents:[], httpUsage:usage}
      const original = JSON.stringify(state)
      db.prepare('INSERT OR REPLACE INTO state VALUES(1,?)').run(original)
      assert.equal(probe('/ready',db).code,503)
      assert.equal(reserveHttp(state, 5, new Date('2027-01-01')), 'invalid')
      assert.equal(JSON.stringify(state), original)
    }
  } finally {
    db.close()
  }
})

test('probes distinguish live from storage ready without model traffic', () => {
  const db = new DatabaseSync(':memory:')
  const unavailable = {code:503, status:'not_ready'}
  try {
    assert.deepEqual(probe('/health',db), {code:200, status:'ok'})
    assert.deepEqual(probe('/ready',db), unavailable)
    db.exec('CREATE TABLE state(id INTEGER PRIMARY KEY,body TEXT NOT NULL)')
    assert.deepEqual(probe('/ready',db), unavailable)
    const write = db.prepare('INSERT OR REPLACE INTO state(id,body) VALUES(1,?)')
    for (const bad of ['broken', '{}', '{"agents":[],"jobs":false}']) {
      write.run(bad)
      assert.deepEqual(probe('/ready',db), unavailable)
    }
    write.run('{"agents":[],"jobs":[]}')
    assert.deepEqual(probe('/ready',db), {code:200,status:'ready'})
    assert.equal(probe('/state',db),null)
  } finally {
    db.close()
  }
  assert.deepEqual(probe('/ready',db), unavailable)
})

test('request metadata omits unrecognised paths and query strings', () => {
  const response = new EventEmitter()
  const headers = {}, logs = []
  response.setHeader = (key, value) => { headers[key] = value }
  observeResponse('/state?project=private',response, line => logs.push(line))
  response.statusCode = 401
  response.emit('finish')
  assert.equal(logs.length,1)
  const entry = JSON.parse(logs[0])
  assert.equal(entry.requestId,headers['X-Request-ID'])
  assert.equal(entry.status,401)
  assert.equal(entry.route,'other')
  assert.ok(!logs[0].includes('private'))
})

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
