import assert from 'node:assert/strict'
import { draftQuote } from './quote-draft.mjs'
import { routeQuote } from './quote-route.mjs'

export const models = ['openai/gpt-oss-20b','openai/gpt-oss-120b']
export const modes = ['single','parallel','router','agent']
const catalog = {A:125,B:317}
export const inputs = Array.from({length:50},(_,i)=>{
  const id=i+1
  return {id,sku:id%5===0?'X':id%2?'A':'B',quantity:id%7?id:0}
})

export function plan(mode) {
  assert.ok(modes.includes(mode))
  const batches=[], local=[]
  const add=(rows,model)=>batches.push({model,ids:rows.map(r=>r.id)})
  if(mode==='router'){
    const groups=[[],[]]
    for(const row of inputs){
      const route=routeQuote(catalog,row,2*1024**3,'small','compact')
      if(route.action==='clarify') local.push(row.id)
      else groups[route.model==='qwen2.5-coder:1.5b'?1:0].push(row)
    }
    groups.forEach((g,m)=>{for(let i=0;i<g.length;i+=10)add(g.slice(i,i+10),models[m])})
  }else{
    for(let i=0;i<50;i+=10)add(inputs.slice(i,i+10),models[(i/10)%2])
  }
  return {local,batches}
}

export function prompt(mode,ids){
  const instruction=mode==='agent'?'Choose tool D=draftQuote or C=clarify.':'Classify D=draft or C=clarify.'
  return instruction+' D requires SKU A or B AND quantity greater than zero. Otherwise C. Each line is independent. Return ONLY a JSON array of '+ids.length+' strings, each "D" or "C", in the original order. No explanations.\n'+
    ids.map(id=>{const r=inputs[id-1];return 'SKU '+r.sku+' quantity '+r.quantity}).join('\n')
}

export function evaluate(mode,calls){
  const {local,batches}=plan(mode)
  assert.equal(calls.length,batches.length)
  const answers=new Map(local.map(id=>[id,'C']))
  let invalid=0, tools=0
  for(const [i,call] of calls.entries()){
    assert.deepEqual(call.ids,batches[i].ids)
    assert.equal(call.model,batches[i].model)
    let values
    try {values=JSON.parse(call.answer)} catch {}
    if(call.cut || !Array.isArray(values)||values.length!==call.ids.length||
       !values.every(v=>v==='D'||v==='C')){invalid++;values=[]}
    call.ids.forEach((id,j)=>answers.set(id,values[j]??'invalid'))
  }
  assert.equal(answers.size,50)
  const rows=inputs.map(({id,sku,quantity})=>{
    const expected=sku!=='X'&&quantity>0?'D':'C'
    const answer=answers.get(id)
    let toolOK=true
    if(mode==='agent'&&answer==='D'){
      tools++
      const result=draftQuote(catalog,[{sku,quantity}])
      toolOK=result.status==='draft'&&Number(result.totalKopecks)===quantity*(sku==='A'?125:317)
    }
    return {id,expected,answer,success:answer===expected&&toolOK}
  })
  return {rows,local:local.length,tools,invalid,correct:rows.filter(r=>r.success).length}
}
