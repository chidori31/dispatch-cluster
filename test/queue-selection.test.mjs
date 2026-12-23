import test from 'node:test'
import assert from 'node:assert/strict'
import { selectQueuedJob } from '../queue-selection.mjs'

function setup() {
  const agents = [{ id: 'a', priority: 8 }, { id: 'b', priority: 10 }]
  const jobs = agents.map(({ id }, at) => ({ aid: id, at, state: 'queued' }))
  const pick = (node = 'TITAN', now = 100) => selectQueuedJob({
    jobs, agents, node, now, canRun: a => !a.blocked,
    local: a => !a.remote, available: (a, n) => !a.node || a.node === n,
  })
  return { agents, jobs, pick }
}

test('priority changes apply to waiting jobs only and preserve the active lease', () => {
  const { agents, jobs, pick } = setup()
  assert.equal(pick(), jobs[1])
  agents[0].priority = 90
  assert.equal(pick(), jobs[0])
  Object.assign(jobs[0], { state: 'running', lease: 'active' })
  Object.freeze(jobs[0])
  assert.equal(pick(), jobs[1])
  assert.equal(jobs[0].lease, 'active')
})

test('ties use creation time then stable queue order', () => {
  const { agents, jobs, pick } = setup()
  agents[0].priority = agents[1].priority
  jobs.reverse()
  assert.equal(pick(), jobs[1])
  jobs[1].at = jobs[0].at
  assert.equal(pick(), jobs[0])
})

test('priority never bypasses confidentiality, node eligibility or retry delay', () => {
  const { agents, jobs, pick } = setup()
  jobs[1].confidential = true
  assert.equal(pick('NOMAD'), jobs[0])
  agents[1].remote = true
  assert.equal(pick(), jobs[0])
  agents[1].remote = false
  Object.assign(jobs[1], { lastFailure: { node: 'TITAN' }, retryAfter: 150 })
  assert.equal(pick(), jobs[0])
  assert.equal(pick('TITAN', 150), jobs[1])
  agents[1].blocked = true
  agents[0].node = 'NOMAD'
  assert.equal(pick('TITAN', 151), undefined)
})
