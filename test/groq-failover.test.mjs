import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { transientFailure,groqAlternate } from '../providers.mjs'

const small='openai/gpt-oss-20b', large='openai/gpt-oss-120b'
const mock = `
globalThis.fetch = async (url,opt) => {
  const {model,messages}=JSON.parse(opt.body)
  const task=messages[0].content.split('\\n').at(-1)
  if (task==='cancel') await new Promise(resolve=>setTimeout(resolve,200))
  if (task==='both' || model==='openai/gpt-oss-20b')
    return new Response('',{status:Number(task)||503})
  return Response.json({choices:[{message:{content:'ok'},finish_reason:'stop'}]})
}`

async function controller(t,env={}) {
  const home=mkdtempSync(join(tmpdir(),'dispatch-failover-'))
  const child=fork(new URL('../server.mjs',import.meta.url),[],{
    silent:true,execArgv:['--import','data:text/javascript,'+encodeURIComponent(mock)],
    env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,DISPATCH_PROJECT:home,
      DISPATCH_HOME:home,DISPATCH_PORT:'0',DISPATCH_DISABLE_LOCAL_WORKER:'1',...env}
  })
  const exit=once(child,'exit')
  t.after(async()=>{child.kill();await exit;rmSync(home,{recursive:true,force:true})})
  child.stdout.resume()
  child.stderr.resume()
  const [{url}]=await once(child,'message',{signal:AbortSignal.timeout(10000)})
  const {origin,hash}=new URL(url)
  async function api(b) {
    const res=await fetch(origin+(b?'/action':'/state'),{method:b?'POST':'GET',
      headers:{authorization:'Bearer '+hash.slice(1)},body:JSON.stringify(b),signal:AbortSignal.timeout(3000)})
    const data=await res.json()
    if(!res.ok)throw Error(data.error)
    return data
  }
  const {id:target}=await api({op:'agent',agent:{name:'fixture',role:'tester',type:'Groq',model:small,enabled:true},key:'fixture'})
  const submit=async task=>(await api({op:'submit',task,target})).ids[0]
  async function wait(id) {
    for(let i=0;i<100;i++){
      const state=await api()
      const job=state.jobs.find(j=>j.id===id)
      if(job.state!=='running')return {job,budget:state.httpBudget}
      await delay(20)
    }
    throw Error('job timeout')
  }
  return {api,submit,wait,target}
}

test('Groq fallback permits only transient errors and named alternatives',()=>{
  assert.equal(groqAlternate({type:'Groq',model:large}),small)
  assert.equal(groqAlternate({type:'Compatible',model:large}),undefined)
  for(const n of [400,401,402,403,404,429])assert.equal(transientFailure(Error('HTTP '+n)),undefined)
  for(const n of [408,500,502,503,504])assert.equal(transientFailure(Error('HTTP '+n)),'HTTP '+n)
  assert.equal(transientFailure(new DOMException('idle','TimeoutError')),'timeout')
  assert.equal(transientFailure(Error('fetch failed',{cause:{code:'ECONNRESET'}})),'network')
})

test('one additional call only with explicit approval, no retry of 401 or 429',async t=>{
  const {api,submit,wait,target}=await controller(t)
  await assert.rejects(api({op:'submit',target,task:'private',confidential:true}),/Конфиденциальная/)
  let calls=0
  for(const [task,fallbackModel,expected,attempts] of [
    ['503',undefined,'error',1],['503',large,'done',2],['both',large,'error',2],
    ['401',large,'error',1],['429',large,'limit',1]]){
    const id=await submit(task)
    await assert.rejects(api({op:'approve',id,fallbackModel:'other'}),/резервная/)
    await api({op:'approve',id,fallbackModel})
    const {job,budget}=await wait(id)
    assert.equal(budget.attempts,calls+=attempts)
    assert.equal(job.state,expected)
    assert.equal(job.executedModel,attempts===2?large:undefined)
    if(expected==='done')assert.equal(job.answer,'ok')
  }
})

test('cost reservation for the alternative is checked before sending',async t=>{
  const {api,submit,wait}=await controller(t,{DISPATCH_HTTP_DAILY_MICROUSD:'8',
    DISPATCH_HTTP_RESERVES_JSON:JSON.stringify({Groq:{[small]:3,[large]:6}})})
  const id=await submit('503')
  await api({op:'approve',id,fallbackModel:large})
  const {job,budget}=await wait(id)
  assert.equal(job.state,'limit')
  assert.equal(job.executedModel,undefined)
  assert.equal(budget.attempts,1)
  assert.equal(budget.reservedMicroUSD,3)
})

test('cancellation prevents delayed failure from starting another request',async t=>{
  const {api,submit,wait}=await controller(t)
  const id=await submit('cancel')
  await api({op:'approve',id,fallbackModel:large})
  await api({op:'cancel',id})
  await delay(320)
  const {job,budget}=await wait(id)
  assert.equal(job.state,'cancelled')
  assert.equal(budget.attempts,1)
})
