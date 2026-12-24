import { parseQuote } from './quote-request.mjs'
import { compareOffers } from './supplier-report.mjs'
import { routeQuote } from './quote-route.mjs'
import { selectQueuedJob } from './queue-selection.mjs'

const valid = ok => { if (!ok) throw Error('Некорректные данные проверки решения') }
const label = x => typeof x === 'string' && /^[\p{L}\p{N}_.:-]{1,64}$/u.test(x)
const object = x => x && typeof x === 'object' && !Array.isArray(x)
const natural = x => Number.isSafeInteger(x) && x >= 0
function catalog(c) {
  valid(object(c) && Object.keys(c).length <= 100 &&
    Object.entries(c).every(([sku, price]) => label(sku) && natural(price)))
  return c
}

// Owner-supplied local facts only. Never read a model answer or a benchmark label here.
export function localDecision(d) {
  valid(object(d) && JSON.stringify(d).length <= 16000)
  switch (d.type) {
    case 'quote': {
      valid(typeof d.request === 'string' && d.request.length <= 4000 && Array.isArray(d.items))
      const q = parseQuote(catalog(d.catalog), d.request, JSON.stringify({items:d.items}))
      return q.status === 'draft' ? String(q.totalKopecks) : 'clarify'
    }
    case 'capacity': {
      valid(natural(d.availableBytes) && label(d.fallback) && ['compact','default'].includes(d.profile) &&
        object(d.item) && label(d.item.sku))
      const result = routeQuote(catalog(d.catalog), d.item, d.availableBytes, d.fallback, d.profile)
      return result.model ?? result.action
    }
    case 'bids': {
      valid(Array.isArray(d.suppliers) && d.suppliers.every(s => label(s?.name) && !s.name.includes(':')))
      const [best] = compareOffers(d)
      return best.total === null ? 'none' : best.name + ':' + best.total
    }
    case 'queue': {
      valid(['TITAN','NOMAD'].includes(d.node) && natural(d.now) &&
        Array.isArray(d.agents) && Array.isArray(d.jobs) &&
        new Set(d.agents.map(a=>a?.id)).size === d.agents.length &&
        d.agents.every(a=>label(a?.id) && Number.isFinite(a.priority) &&
          [a.blocked,a.remote,a.available].every(v=>v===undefined || typeof v==='boolean')) &&
        d.jobs.every(j=>label(j?.aid) && natural(j.at) && typeof j.state==='string' &&
          (j.confidential===undefined || typeof j.confidential==='boolean') &&
          (j.retryAfter===undefined || natural(j.retryAfter))))
      const chosen = selectQueuedJob({jobs:d.jobs,agents:d.agents,node:d.node,now:d.now,
        canRun:a=>!a.blocked,local:a=>!a.remote,available:a=>a.available!==false})
      return chosen?.aid ?? 'defer'
    }
    default: throw Error('Неизвестный тип проверки')
  }
}

export function verifyDecision(facts, text, cut) {
  const local = localDecision(facts)
  const proposal = typeof text === 'string' ? text.trim() : ''
  const reason = cut ? 'truncated' : !proposal || proposal.length > 128 || /[\r\n]/.test(proposal)
    ? 'format' : proposal !== local ? 'mismatch' : 'match'
  const accepted = reason === 'match'
  return {answer:accepted ? proposal : local, route:accepted ? 'model' : 'local', reason}
}
