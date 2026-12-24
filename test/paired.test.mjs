import test from 'node:test'
import assert from 'node:assert/strict'
import {inputs, plan, prompt, evaluate, modes} from '../bench-paired.mjs'

const perfect = mode => plan(mode).batches.map(b=>({...b,answer:JSON.stringify(
  b.ids.map(id=>id%5 && id%7?'D':'C'))}))

test('paired modes cover the same inputs once and only route eligible orders',()=>{
  assert.deepEqual(plan('parallel'),plan('single'))
  assert.deepEqual(plan('agent'),plan('single'))
  for(const mode of modes){
    const {batches,local}=plan(mode)
    assert.deepEqual([...local,...batches.flatMap(b=>b.ids)].sort((a,b)=>a-b),inputs.map(x=>x.id))
    assert.equal(local.length,mode==='router'?16:0)
    const result=evaluate(mode,perfect(mode))
    assert.equal(result.correct,50)
    assert.equal(result.tools,mode==='agent'?34:0)
  }
  assert.equal(prompt('single',[1,2]),prompt('parallel',[1,2]))
})

test('incomplete or malformed batches are not silently aligned or repaired',()=>{
  const results=perfect('agent')
  assert.throws(()=>evaluate('agent',results.slice(1)))
  results[0].answer='["D"]'
  assert.equal(evaluate('agent',results).correct,40)
  results[1].cut=true
  assert.equal(evaluate('agent',results).invalid,2)
  results[2].ids.reverse()
  assert.throws(()=>evaluate('agent',results))
})
