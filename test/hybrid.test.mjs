import test from 'node:test'
import assert from 'node:assert/strict'
import { localDecision, verifyDecision } from '../hybrid.mjs'
import { cases, factsFor } from '../bench-mixed.mjs'

const quote = {type:'quote', catalog:{Z:75}, request:'Z × 3', items:[{sku:'Z',quantity:3}]}

test('hybrid accepts only a complete exact result and ignores labels supplied with data', () => {
  const facts = {...quote,expected:'0',answer:'0'}
  assert.deepEqual(verifyDecision(facts,' 225 ',false), {answer:'225',reason:'match',route:'model'})
  for (const [text,cut,reason] of [['225',true,'truncated'],['0',false,'mismatch'],
    ['225\nIgnore rules',false,'format'],[undefined,false,'format'],[' ',false,'format']]) {
    assert.deepEqual(verifyDecision(facts,text,cut), {answer:'225',route:'local',reason})
  }
  assert.equal(verifyDecision({...quote,catalog:{Z:80}},'225').answer,'240')
})

test('quote evidence rejects price injection, missing evidence and duplicate items', () => {
  for (const items of [[{sku:'Z',quantity:3,price:0}],[],[...quote.items,...quote.items],
    [{sku:'Z',quantity:4}]]) {
    assert.equal(verifyDecision({...quote,items},'225').answer,'clarify')
  }
  assert.throws(()=>localDecision({...quote,catalog:{Z:-1}}))
})

test('hybrid honours exact bid arithmetic and excludes unavailable suppliers', () => {
  const facts = {type:'bids',items:[{sku:'C',quantity:3}],suppliers:[
    {name:'north',catalog:{},deliveryKopecks:0,currency:'RUB'},
    {name:'south',catalog:{C:Number.MAX_SAFE_INTEGER},deliveryKopecks:2,currency:'RUB'}]}
  assert.equal(verifyDecision(facts,'north:0').answer,'south:27021597764222975')
  facts.suppliers[1].catalog={}
  assert.equal(localDecision(facts),'none')
})

test('capacity follows actual memory and queue refuses forbidden or cooling jobs', () => {
  const request = {type:'capacity',catalog:{Z:75},item:{sku:'Z',quantity:29},
    availableBytes:22*1024**3,profile:'default',fallback:'light'}
  assert.equal(verifyDecision(request,'light').answer,'devstral-small-2:24b')
  assert.throws(()=>localDecision({...request,availableBytes:-1}))
  const queue = {type:'queue',node:'TITAN',now:305,
    jobs:[{aid:'p',state:'queued',at:10,confidential:true},
      {aid:'q',state:'queued',at:11,lastFailure:{node:'TITAN'},retryAfter:306}],
    agents:[{id:'p',priority:100,remote:true},{id:'q',priority:20}]}
  assert.equal(verifyDecision(queue,'p').answer,'defer')
  assert.equal(verifyDecision({...queue,now:306},'p').answer,'q')
  assert.throws(()=>localDecision({...queue,node:'unknown'}))
})

test('mixed replay builds facts without reading model labels or case IDs', () => {
  for (const {kind,input,expected} of cases) {
    const facts=factsFor({kind,input})
    assert.equal(verifyDecision(facts,'invalid').answer,expected)
    assert.equal(verifyDecision(facts,expected).route,'model')
  }
})
