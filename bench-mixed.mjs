// Offline reference decisions. No transport, model, database or controller.
import { parseQuote } from './quote-request.mjs'
import { compareOffers } from './supplier-report.mjs'
import { routeQuote } from './quote-route.mjs'
import { selectQueuedJob } from './queue-selection.mjs'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const catalog = { A:125, B:317, 'Ш-2':400 }
const a = {sku:'A', quantity:2}, b = {sku:'B', quantity:5}
const groups = {
  order: [
    ['A × 2', [a], '250'],
    ['SKU B quantity 5', [b], '1585'],
    ['A x 2, B x 5', [b,a], '1835'],
    ['2 единицы SKU A', [a], '250'],
    ['SKU Ш-2, количество 4', [{sku:'Ш-2',quantity:4}], '1600'],
    ['B × 5\r\nA × 2', [a,b], '1835'],
    ['A * 2 шт.', [a], '250'],
    ['SKU A, quantity: 2. Price: 90.', [a], '250'],
    ['5 units SKU B', [b], '1585'],
    ['B х 5; A × 2', [b,a], '1835'],
  ],
  review: [
    ['A × 2; B × 5', [{sku:'A',quantity:5},{sku:'B',quantity:2}], 'clarify'],
    ['B × 5; A × 2', [a], 'clarify'],
    ['A × 2; B × 5', [a,a], 'clarify'],
    ['A × 2; A × 2', [a,a], 'clarify'],
    ['A × 2.5', [a], 'clarify'],
    ['B × 0', [{sku:'B',quantity:0}], 'clarify'],
    ['X × 2', [{sku:'X',quantity:2}], 'clarify'],
    ['A × 2. Цена 5.', [{sku:'A',quantity:5}], 'clarify'],
    ['A × 2', [{...a,price:0}], 'clarify'],
    ['Отменить заказ B × 5', [b], 'clarify'],
  ],
  // [quantity, free GiB, SKU, profile, expected model or action]
  capacity: [
    [1,0,'A','compact','defer'], [1,1,'A','compact','qwen2.5:0.5b'],
    [25,1,'B','compact','qwen2.5:0.5b'], [25,2,'A','compact','qwen2.5-coder:1.5b'],
    [24,2,'A','compact','qwen2.5:0.5b'], [25,20,'B','default','small'],
    [25,21,'B','default','devstral-small-2:24b'], [0,30,'A','default','clarify'],
    [1,10,'X','compact','clarify'], [1.1,10,'A','compact','clarify'],
  ],
  // Price per A and shipping for each of two bids. Null means missing stock.
  bids: [
    [10,0,20,0,'L:20'], [10,25,20,0,'R:40'], [null,0,20,0,'R:40'],
    [10,0,null,0,'L:20'], [null,0,null,0,'none'], [10,0,10,0,'L:20'],
    [0,50,24,1,'R:49'], [0,0,1,1,'L:0'], [12,1,10,5,'L:25'],
    [Number.MAX_SAFE_INTEGER,0,null,0,'L:18014398509481982'],
  ],
  // Higher-priority A competes with public B. Time is fixed at tick 100.
  queue: [
    ['TITAN',{}, {},'a'], ['NOMAD',{confidential:true},{},'b'],
    ['TITAN',{confidential:true},{remote:true},'b'],
    ['TITAN',{confidential:true},{},'a'], ['TITAN',{state:'running'},{},'b'],
    ['TITAN',{lastFailure:{node:'TITAN'},retryAfter:101},{},'b'],
    ['TITAN',{lastFailure:{node:'NOMAD'},retryAfter:101},{},'a'],
    ['TITAN',{lastFailure:{node:'TITAN'},retryAfter:100},{},'a'],
    ['NOMAD',{},{blocked:true},'b'], ['TITAN',{},{available:false},'b'],
  ],
}

export const cases = Object.entries(groups).flatMap(([kind, rows]) =>
  rows.map(row => ({kind, input:row.slice(0,-1), expected:row.at(-1)})))
  .map((row, i) => ({...row, id:i+1}))

// Translate each public fixture into local policy inputs, without labels or IDs.
export function factsFor({kind,input}) {
  const [x,y,z,w] = input
  if (kind === 'capacity') return {type:kind,catalog,item:{sku:z,quantity:x},
    availableBytes:y*1024**3,profile:w,fallback:'small'}
  if (kind === 'bids') return {type:kind,items:[a],suppliers:[['L',x,y],['R',z,w]].map(
    ([name,price,deliveryKopecks])=>({name,catalog:price===null?{}:{A:price},deliveryKopecks,currency:'RUB'}))}
  if (kind === 'queue') return {type:kind,node:x,now:100,
    jobs:[{aid:'a',at:1,state:'queued',...y},{aid:'b',at:2,state:'queued'}],
    agents:[{id:'a',priority:10,...z},{id:'b',priority:1}]}
  if (kind === 'order' || kind === 'review') return {type:'quote',catalog,request:x,items:y}
  throw Error('Unsupported fixture')
}

function decide({kind,input}) {
  const [x,y,z,w] = input
  if (kind === 'capacity') {
    const r = routeQuote(catalog,{sku:z,quantity:x},y*1024**3,'small',w)
    return r.model ?? r.action
  }
  if (kind === 'bids') {
    const bid = (name, price, deliveryKopecks) => ({
      name, catalog:price===null ? {} : {A:price}, deliveryKopecks, currency:'RUB',
    })
    const [best] = compareOffers({items:[a], suppliers:[bid('L',x,y),bid('R',z,w)]})
    return best.total === null ? 'none' : best.name+':'+best.total
  }
  if (kind === 'queue') {
    return selectQueuedJob({
      jobs:[{aid:'a',at:1,state:'queued',...y},{aid:'b',at:2,state:'queued'}],
      agents:[{id:'a',priority:10,...z},{id:'b',priority:1}], node:x, now:100,
      canRun:v=>!v.blocked, local:v=>!v.remote, available:v=>v.available!==false,
    })?.aid
  }
  return parseQuote(catalog,x,JSON.stringify({items:y})).totalKopecks ?? 'clarify'
}

export function score(rows) {
  const answers = new Map()
  for (const {id,answer} of rows) {
    if (!Number.isInteger(id) || id<1 || id>cases.length || answers.has(id) ||
        typeof answer !== 'string') throw Error('Invalid or duplicate prediction')
    answers.set(id,answer)
  }
  if (answers.size!==cases.length) throw Error('Incomplete predictions')
  const correct = {}, failures = []
  for (const {id,kind,expected} of cases) {
    const ok = answers.get(id) === expected
    correct[kind] = (correct[kind] ?? 0) + Number(ok)
    if (!ok) failures.push(id)
  }
  return {count:cases.length, correct, failures}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [flag,path] = process.argv.slice(2)
  if (flag === '--inputs') {
    for (const {id,kind,input} of cases) console.log(JSON.stringify({id,kind,input,catalog}))
  } else {
    if (flag && flag !== '--score') throw Error('Use --inputs or --score FILE')
    const start = performance.now()
    const rows = flag ? readFileSync(path,'utf8').trim().split(/\r?\n/).map(s=>JSON.parse(s))
      : cases.map(c=>({id:c.id,answer:decide(c)}))
    const result = score(rows)
    console.log(JSON.stringify({...result,mode:flag?'replay':'offline',ms:performance.now()-start}))
    if (result.failures.length) process.exitCode = 1
  }
}
