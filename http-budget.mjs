export function dailyLimit(value) {
  if (value === undefined) return Infinity
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw Error('Invalid DISPATCH_HTTP_DAILY_LIMIT')
  return Number(value)
}

export function validUsage(usage) {
  if (usage === undefined) return true // databases predating the first call
  if (!Number.isSafeInteger(usage?.attempts) || usage.attempts < 0 ||
      typeof usage.day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(usage.day)) return false
  const date = new Date(usage.day)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === usage.day
}

// Synchronous reservation. The caller saves this with the job before sending.
export function reserveHttp(state, limit, now = new Date()) {
  const usage = state.httpUsage
  if (!validUsage(usage)) return 'invalid'
  const day = now.toISOString().slice(0, 10)
  if (usage && day < usage.day) return 'clock'
  const attempts = usage?.day === day ? usage.attempts : 0
  if (attempts >= limit || attempts === Number.MAX_SAFE_INTEGER) return 'limit'
  state.httpUsage = { day, attempts: attempts + 1 }
  return 'reserved'
}
