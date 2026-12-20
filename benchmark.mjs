import { generate, models } from './providers.mjs'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'

const image = 'python:3.12-slim'
const requested = process.argv.slice(2)
const profiles = ['qwen2.5-coder:7b','qwen3-coder:30b','qwen3.6:35b','devstral-small-2:24b','titan-q8:latest']
const cases = [
  {
    id:'dependencies',
    prompt: `Write Python 3.12 module with function build_order(graph: dict[str, list[str]]) -> list[str].
Each key is a task, its values are prerequisites. Include prerequisites not present as keys as independent tasks. Repeated prerequisites count once. Return lexicographically smallest valid topological order (always choose smallest available name). Raise ValueError on ANY cycle, including self-cycle. Do not mutate input. Use efficient O((V+E) log V) or better algorithm. Standard library only. Return only Python code, no markdown or explanation.`,
    tests: `
class Checks(unittest.TestCase):
 def test_diamond(self):
  self.assertEqual(build_order({'d':['b','c'],'b':['a'],'c':['a'],'a':[]}),list('abcd'))
 def test_unknown(self):
  self.assertEqual(build_order({'z':['x','x'],'a':[]}),['a','x','z'])
 def test_dynamic_tie(self):
  self.assertEqual(build_order({'a':['b'],'b':[],'c':[]}),['b','a','c'])
 def test_cycle(self):
  with self.assertRaises(ValueError): build_order({'a':['b'],'b':['a'],'c':[]})
 def test_self(self):
  with self.assertRaises(ValueError): build_order({'a':['a']})
 def test_empty(self):
  self.assertEqual(build_order({}),[])
 def test_immutable(self):
  g={'a':['b','b']}; build_order(g); self.assertEqual(g,{'a':['b','b']})
 def test_large(self):
  g={str(i):[str(i-1)] for i in range(1,3000)}
  self.assertEqual(build_order(g),[str(i) for i in range(3000)])
` },
  {
    id:'ttl_cache',
    prompt:`Implement Python 3.12 class TTLCache(capacity: int, ttl: float, clock: Callable[[], float]).
Methods put(key: str, value: object) -> None, get(key: str) -> object (raise KeyError if missing or expired), len(cache). TTL measured from last put; expiry when clock() >= insertion + ttl. Successful get updates LRU order, not TTL. put overwrites and refreshes TTL and LRU. Evict least recently used LIVE key only if capacity exceeded after expired entries removed. len counts only live keys. Raise ValueError for capacity <= 0 or ttl <= 0. Store None as valid value. Standard library only. Return only Python code without markdown.`,
    tests:`
class Checks(unittest.TestCase):
 def setUp(self):
  self.t=0; self.c=TTLCache(2,10,lambda:self.t)
 def test_lru(self):
  self.c.put('a',1); self.c.put('b',2); self.c.get('a'); self.c.put('c',3)
  with self.assertRaises(KeyError): self.c.get('b')
  self.assertEqual(self.c.get('a'),1)
 def test_expiry(self):
  self.c.put('a',1); self.t=9; self.assertEqual(self.c.get('a'),1); self.t=10
  with self.assertRaises(KeyError): self.c.get('a')
 def test_refresh(self):
  self.c.put('a',1); self.t=5; self.c.put('a',2); self.t=10
  self.assertEqual(self.c.get('a'),2)
 def test_expired_not_evict_live(self):
  self.c.put('a',1); self.t=5; self.c.put('b',2); self.c.get('a'); self.t=10; self.c.put('c',3)
  self.assertEqual(self.c.get('b'),2); self.assertEqual(len(self.c),2)
 def test_len(self):
  self.c.put('a',1); self.t=10; self.assertEqual(len(self.c),0)
 def test_none(self):
  self.c.put('a',None); self.assertIsNone(self.c.get('a'))
 def test_invalid(self):
  for cap,ttl in [(0,10),(-1,10),(2,0),(2,-1)]:
   with self.assertRaises(ValueError): TTLCache(cap,ttl,lambda:0)
 def test_overwrite_order(self):
  self.c.put('a',1); self.c.put('b',2); self.c.put('a',3); self.c.put('c',4)
  with self.assertRaises(KeyError): self.c.get('b')
  self.assertEqual(self.c.get('a'),3)
` },
  {
    id:'async_pool',
    prompt:`Implement async Python 3.12 function bounded_map(fn, items, limit: int) -> list. fn is an async callable; items is any synchronous iterable. Return results in input order. At most limit calls may execute concurrently. Raise ValueError for limit <= 0, even empty input. If any call raises, promptly cancel and await remaining started calls before re-raising original exception (not ExceptionGroup). If caller cancels bounded_map, cancel and await all children before propagating cancellation. No leaked tasks. Standard library only. Return only Python code without markdown.`,
    tests:`
import asyncio
class Checks(unittest.IsolatedAsyncioTestCase):
 async def test_order(self):
  async def f(i):
   await asyncio.sleep(.002*(5-i)); return i*2
  self.assertEqual(await bounded_map(f,range(5),3),[0,2,4,6,8])
 async def test_limit(self):
  active=peak=0
  async def f(i):
   nonlocal active,peak
   active+=1; peak=max(peak,active)
   await asyncio.sleep(.005); active-=1; return i
  self.assertEqual(await bounded_map(f,range(8),2),list(range(8)))
  self.assertEqual(peak,2)
 async def test_empty(self):
  self.assertEqual(await bounded_map(None,[],2),[])
 async def test_invalid(self):
  with self.assertRaises(ValueError): await bounded_map(None,[],0)
 async def test_iterable(self):
  async def f(i): return i+1
  self.assertEqual(await bounded_map(f,(i for i in range(4)),2),[1,2,3,4])
 async def test_failure_cleanup(self):
  active=0
  async def f(i):
   nonlocal active
   active+=1
   try:
    if i==0: await asyncio.sleep(.01); raise RuntimeError('bug')
    await asyncio.sleep(10)
   finally: active-=1
  with self.assertRaisesRegex(RuntimeError,'bug'):
   await asyncio.wait_for(bounded_map(f,range(8),3),.5)
  self.assertEqual(active,0)
 async def test_cancel_cleanup(self):
  active=0
  started=asyncio.Event()
  async def f(i):
   nonlocal active
   active+=1; started.set()
   try: await asyncio.sleep(10)
   finally: active-=1
  t=asyncio.create_task(bounded_map(f,range(8),2))
  await asyncio.wait_for(started.wait(),.5)
  t.cancel()
  with self.assertRaises(asyncio.CancelledError): await asyncio.wait_for(t,.5)
  self.assertEqual(active,0)
 async def test_limit_one(self):
  order=[]
  async def f(i): order.append(i); return i
  self.assertEqual(await bounded_map(f,[3,1,2],1),[3,1,2])
  self.assertEqual(order,[3,1,2])
` }
]
const wrapper = `
import sys,json,unittest,traceback
data=json.load(sys.stdin)
scope={'__name__':'candidate'}
try:
 exec(compile(data['code'],'candidate.py','exec'),scope)
 scope['unittest']=unittest
 exec(compile(data['tests'],'checks.py','exec'),scope)
 suite=unittest.defaultTestLoader.loadTestsFromTestCase(scope['Checks'])
 result=unittest.TextTestRunner(stream=sys.stderr,verbosity=1).run(suite)
 print('DISPATCH_RESULT '+json.dumps({'passed':result.testsRun-len(result.failures)-len(result.errors)-len(result.skipped),'total':result.testsRun}))
except BaseException:
 traceback.print_exc()
 sys.exit(1)
`
function codeOnly(text) {
  const block = text.match(/\x60\x60\x60(?:python|py)?\s*\n([\s\S]*?)\x60\x60\x60/i)
  return (block?.[1] || text).trim()
}
function runChecks(code, c) {
  const name = 'dispatch-bench-' + randomUUID()
  try {
    const d = spawnSync('docker',['run','--rm','--name',name,'-i','--pull','never','--network','none','--read-only','--tmpfs','/tmp:rw,noexec,nosuid,size=32m','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','256m','--cpus','1','--user','65534:65534',image,'python','-I','-c',wrapper],{
      input:JSON.stringify({code,tests:c.tests}),encoding:'utf8',timeout:30000,maxBuffer:512000,windowsHide:true
    })
    const line = d.stdout?.match(/^DISPATCH_RESULT (\{.*\})$/m)
    let score
    try { score = line && JSON.parse(line[1]) } catch {}
    const passed = d.status===0 && score?.total===8 && Number.isInteger(score.passed) && score.passed>=0 && score.passed<=8 ? score.passed : 0
    return {passed,total:8,log:(d.stderr||d.error?.message||'').slice(-4000)}
  } finally { spawnSync('docker',['rm','-f',name],{stdio:'ignore',timeout:10000,windowsHide:true}) }
}
const pre = spawnSync('docker',['image','inspect',image],{stdio:'ignore',timeout:15000})
if(pre.status!==0) throw Error('Start Docker Desktop (Linux containers), then docker pull '+image)
const engine = spawnSync('docker',['run','--rm','--pull','never','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','256m','--user','65534:65534',image,'python','-I','-c','print(42)'],{encoding:'utf8',timeout:30000,windowsHide:true})
if(engine.status!==0 || engine.stdout.trim()!=='42') throw Error('Docker preflight failed. Check Linux containers and permissions.')
const installed = await models()
const selected = (requested.length?requested:profiles).filter(m=>installed.includes(m))
if (!selected.length) throw Error('No matching installed models; check ollama list')
const folder = resolve(process.env.DISPATCH_BENCH_DIR||'bench-results',new Date().toISOString().replaceAll(':','-'))
mkdirSync(folder,{recursive:true})
const results=[]
console.log('Results:',folder,'Models:',selected.join(', '))
for (const model of selected) {
 for (const c of cases) {
  const at=performance.now()
  console.log('START',model,c.id,new Date().toISOString())
  let row
  try {
   const r=await generate({ model, ctx:4096, maxOutput:2048, think:/^(titan-q8|qwen3\.6)/.test(model)?'off':'auto', prompt:c.prompt },AbortSignal.timeout(3600000),()=>{})
   const code=codeOnly(r.text)
   writeFileSync(join(folder,model.replace(/[^\w.-]/g,'_')+'-'+c.id+'.txt'),code)
   row={model,task:c.id,seconds:+((performance.now()-at)/1000).toFixed(2),tokens:r.output,cut:r.cut,...runChecks(code,c)}
  } catch(e) { row={model,task:c.id,passed:0,total:8,error:e.message} }
  results.push(row); writeFileSync(join(folder,'results.json'),JSON.stringify(results,null,2))
  console.log(model,c.id,row.passed+'/'+row.total,'seconds:',row.seconds??'-',row.error||'')
 }
}
const summary=selected.map(model=>{const rows=results.filter(x=>x.model===model);return {model,passed:rows.reduce((n,x)=>n+x.passed,0),total:24,seconds:+rows.reduce((n,x)=>n+(x.seconds||0),0).toFixed(2)}}).sort((a,b)=>b.passed-a.passed||a.seconds-b.seconds)
console.table(summary)
writeFileSync(join(folder,'summary.json'),JSON.stringify(summary,null,2))
