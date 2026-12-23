// Rebuild the index on each heartbeat: agent priorities can change while jobs wait.
export function selectQueuedJob({ jobs, agents, node, now, canRun, local, available }) {
  const byId = new Map(agents.map(a => [a.id, a]))
  let best
  let priority = -Infinity
  for (const job of jobs) {
    if (job.state !== 'queued') continue
    const agent = byId.get(job.aid)
    if (!agent || !canRun(agent)) continue
    if (job.confidential && (node !== 'TITAN' || !local(agent))) continue
    if (job.lastFailure?.node === node && job.retryAfter > now) continue
    if (!available(agent, node)) continue
    if (!best || agent.priority > priority || (agent.priority === priority && job.at < best.at)) {
      best = job
      priority = agent.priority
    }
  }
  return best
}
