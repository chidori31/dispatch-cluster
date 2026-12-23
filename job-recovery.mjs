export function transitionJob(job, state, note, at, streams) {
  job.state = state
  job.note = note
  job.changed = at
  delete streams[job.id]
  delete job.lease
  delete job.deadline
}

// The same counter survives lease loss, model failure and controller restarts.
export function reserveRetry(job, cause, at) {
  const used = job.retries ?? 0
  const allowed = Number.isSafeInteger(used) && used >= 0 && used < 3
  const entry = { cause, at, node: job.on, retry: allowed ? used + 1 : null }
  job.failureHistory = [...(job.failureHistory ?? []), entry].slice(-8)
  if (allowed) job.retries = used + 1
  return allowed
}

export function restoreInterrupted(jobs, transition, at) {
  for (const job of jobs) {
    if (job.state !== 'running') continue
    if (job.kind !== 'Ollama') {
      transition(job, 'error', 'Перезапуск. Проверьте результат внешнего вызова вручную.')
    } else if (reserveRetry(job, 'restart', at)) {
      transition(job, 'queued', 'Перезапуск. Локальная задача возвращена в очередь.')
    } else {
      transition(job, 'error', 'Перезапуск. Лимит повторов исчерпан.')
    }
  }
}
