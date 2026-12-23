import assert from 'node:assert/strict'
import { selectQueuedJob } from './queue-selection.mjs'

// CPU-only, all agents eligible. No server, model, database or credentials.
let seed = 18
const next = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n)
const agents = Array.from({ length: 50 }, (_, id) => ({ id, priority: next(101) }))
const jobs = Array.from({ length: 5000 }, (_, at) => ({ aid: next(50), at, state: 'queued' }))
const agent = id => agents.find(a => a.id === id)
const baseline = () => jobs.filter(j => j.state === 'queued' && agent(j.aid))
  .sort((a, b) => agent(b.aid).priority - agent(a.aid).priority || a.at - b.at)[0]
const allow = () => true
const select = () => selectQueuedJob({
  jobs, agents, node: 'TITAN', now: 1, canRun: allow, local: allow, available: allow,
})
const times = [[], []]
for (let i = 0; i < 60; i++) {
  agents[next(50)].priority = next(101)
  const results = []
  for (const k of i % 2 ? [1, 0] : [0, 1]) {
    const t = performance.now()
    results[k] = [baseline, select][k]()
    if (i >= 10) times[k].push(performance.now() - t)
  }
  assert.equal(results[0], results[1])
}
const [sort_ms, scan_ms] = times.map(v => v.sort((a, b) => a - b)).map(v => (v[24] + v[25]) / 2)
console.log(JSON.stringify({agents: 50, jobs: 5000, runs: 50, warmup: 10, sort_ms, scan_ms}))
