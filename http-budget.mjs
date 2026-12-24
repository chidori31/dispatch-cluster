export function dailyLimit(value) {
  if (value === undefined) return Infinity
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw Error('Invalid DISPATCH_HTTP_DAILY_LIMIT')
  return Number(value)
}

export function validUsage(usage) {
  if (usage === undefined) return true // databases predating the first call
  if (usage?.reservedMicroUSD !== undefined &&
      (!Number.isSafeInteger(usage.reservedMicroUSD) || usage.reservedMicroUSD < 0 ||
       usage.reservedMicroUSD < usage.attempts)) return false
  if (!Number.isSafeInteger(usage?.attempts) || usage.attempts < 0 ||
      typeof usage.day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(usage.day)) return false
  const date = new Date(usage.day)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === usage.day
}

// Synchronous reservation. The caller saves this with the job before sending.
export function reserveHttp(state, limit, now = new Date(), policy, agent) {
  const usage = state.httpUsage
  if (!validUsage(usage)) return 'invalid'
  const day = now.toISOString().slice(0, 10)
  if (usage && day < usage.day) return 'clock'
  const attempts = usage?.day === day ? usage.attempts : 0
  if (attempts >= limit || attempts === Number.MAX_SAFE_INTEGER) return 'limit'
  const next = { day, attempts: attempts + 1 }
  if (policy) {
    const spent = attempts ? usage.reservedMicroUSD : 0
    // Unknown historic spend must not become a fresh allowance after restart.
    if (spent === undefined) return 'untracked'
    const price = requestReserve(policy, agent)
    if (price == null) return 'unpriced'
    if (price > policy.limit - spent) return 'budget'
    next.reservedMicroUSD = spent + price
  }
  state.httpUsage = next
  return 'reserved'
}

// Operator-supplied upper bounds in millionths of a US dollar per request.
// No price lookup, exchange rate conversion or automatic refund.
export function costPolicy(rawLimit, rawRates) {
  if (rawLimit === undefined && rawRates === undefined) return undefined
  if (!/^\d+$/.test(rawLimit) || !Number.isSafeInteger(Number(rawLimit)))
    throw Error('Invalid DISPATCH_HTTP_DAILY_MICROUSD')
  const limit = Number(rawLimit)
  const rates = new Map()
  try {
    const data = JSON.parse(rawRates ?? '{}')
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error()
    for (const [provider, models] of Object.entries(data)) {
      if (!provider.trim() || !models || typeof models !== 'object' || Array.isArray(models)) throw Error()
      const entries = new Map()
      for (const [model, price] of Object.entries(models)) {
        if (!model.trim() || !Number.isSafeInteger(price) || price <= 0) throw Error()
        entries.set(model, price)
      }
      rates.set(provider, entries)
    }
  } catch {
    throw Error('Invalid DISPATCH_HTTP_RESERVES_JSON')
  }
  return {limit, rates}
}

export function requestReserve(policy, agent) {
  if (!policy || ['Ollama', 'Codex'].includes(agent?.type)) return undefined
  return policy.rates.get(agent?.type)?.get(agent?.model || '(none)') ?? null
}

export function budgetView(state, limit, policy, now = new Date()) {
  const usage = state.httpUsage, day = now.toISOString().slice(0,10)
  if (!validUsage(usage) || usage?.day > day) return {day, blocked:true}
  const attempts = usage?.day === day ? usage.attempts : 0
  return {day, attempts, limit:Number.isFinite(limit) ? limit : null,
    dailyMicroUSD:policy?.limit ?? null,
    reservedMicroUSD:policy ? (attempts ? usage.reservedMicroUSD ?? null : 0) : null}
}
