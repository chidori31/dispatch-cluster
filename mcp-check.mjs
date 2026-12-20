import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const child=spawn(process.execPath,[fileURLToPath(new URL('./mcp.mjs',import.meta.url))],{stdio:['pipe','pipe','inherit'],windowsHide:true})
const rl=createInterface({input:child.stdout})
const timeout=setTimeout(()=>{console.error('MCP timeout');child.kill();process.exitCode=1},15000)
function send(id,method,params={}) {child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')}
let completed=false
try {
 send(1,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'dispatch-check',version:'1'}})
 for await(const line of rl) {
   const r=JSON.parse(line)
   if(r.error) throw Error(r.error.message)
   if(r.id===1) send(2,'tools/list')
   if(r.id===2) {
     if(!r.result.tools.some(t=>t.name==='dispatch_cluster')) throw Error('Tool not found')
     send(3,'tools/call',{name:'dispatch_cluster',arguments:{op:'list'}})
   }
   if(r.id===3) {
     if(r.result.isError) throw Error(r.result.content[0].text)
     const agents=JSON.parse(r.result.content[0].text)
     if(!Array.isArray(agents)) throw Error('Invalid list response')
     console.log('MCP OK. Agents available:',agents.length)
     console.table(agents.map(({name,type,role,priority,model})=>({name,type,role,priority,model})))
     completed=true
     break
   }
 }
 if(!completed) throw Error('MCP ended before response')
} catch(e) {console.error('MCP check failed:',e.message);process.exitCode=1}
finally {clearTimeout(timeout);child.stdin.end();child.kill();rl.close()}
