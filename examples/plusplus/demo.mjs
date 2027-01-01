import fs from 'node:fs'
import {checkPure,plan} from '../../dist/src/core/index.js'
import {lex} from '../../dist/src/core/lexer.js'
import {STD_TEXT} from '../../dist/src/stdlib/text.js'
import assert from 'node:assert/strict'
function compile(file){
 const source=fs.readFileSync(new URL(file+'.simon',import.meta.url),'utf8')
 const checked=checkPure(source,{libraries:[STD_TEXT]})
 if(checked.status!=='valid'){console.log(file,JSON.stringify(checked.diagnostics).slice(0,850));process.exitCode=1;return}
 return source=>{
 const p=plan(checked,'parse',file==='expression'?{tokens:source}:{source},null)
 if(!p.ok)throw Error(JSON.stringify(p).slice(0,600))
 assert.deepEqual(p.actions,[])
 if(process.env.SIMON_COSTS)console.log(file,JSON.stringify(p.metrics))
 return JSON.parse(JSON.stringify(p.state))
 }
}
const score=compile('score'),scan=compile('lexer')
if(score){
 const input='0   colour cobalt\n4   flash 0.7\n12  colour amber'
 const report=score(input)
 console.log(report)
 assert.equal(report.cues.length,3)
 const bad=score(input.replace('0.7','1.2'))
 assert.equal(bad.line,2)
 assert.equal(bad.cues.length,0)
 assert.equal(input.slice(bad.start,bad.end),'0.7')
}
if(scan)for(const src of ['','12 + 3','(2 + 3) * (7 - 4)','12.5 / 2']){
 assert.deepEqual(scan(src),lex(src).tokens.map(({kind,value,span})=>({kind,value,start:span.start,end:span.end})))
 console.log('Matched',src)
}
if(score){
 const source="0 colour cobalt\r\n  4   flash 1.2  "
 const r=score(source)
 assert.equal(source.slice(r.start,r.end),"1.2")
 assert.equal(r.line,2)
 assert.equal(score('0 flash 0\n0 flash 1').cues.length,2)
 assert.match(score('1 colour violet').error,/amber/)
}
function run(body,input,limits){
 const c=checkPure(body,{libraries:[STD_TEXT]})
 assert.equal(c.status,'valid',JSON.stringify(c.diagnostics))
 return plan(c,'go',input,null,limits)
}
const loop='fn step(x:num)->{done:bool,value:num} { {done:x==2,value:x+1} } on go(e:{n:num})->{state:{finished:bool,value:num,steps:num},actions:list<action>} { {state:run_steps(e.n,0,step),actions:[]} }'
for(const n of [0,1,3,10]){
 const p=run(loop,{n})
 assert.equal(p.ok,true)
 assert.equal(p.state.finished,n>=3)
 assert.equal(p.state.steps,Math.min(n,3))
}
for(const n of [-1,0.5,2001])assert.equal(run(loop,{n}).ok,false)
assert.equal(run(loop,{n:10},{maxFuel:5}).ok,false)
const cur='on go(e:{s:text,i:num})->{state:{char:text,next:num,end:bool},actions:list<action>} { {state:text.cursor(e.s,e.i),actions:[]} }'
const s=String.fromCodePoint(0x1f3b5)
assert.equal(run(cur,{s,i:0}).state.next,2)
assert.equal(run(cur,{s,i:1}).ok,false)
assert.equal(run(cur,{s,i:2}).state.end,true)
console.log("Boundary checks passed")

if(score){
 for(const [src,word] of [['  3  play   blue','play'],['-2 flash 1','-2'],['0 flash 1e999','1e999'],['0 flash 0oops','0oops']]){
  const r=score(src)
  assert.equal(r.cues.length,0)
  assert.equal(src.slice(r.start,r.end),word)
 }
}

const inputWithTabs="0\tcolour cobalt\r\n4\tflash\t1.2"
const issue=score(inputWithTabs)
assert.equal(issue.line,2)
assert.equal(inputWithTabs.slice(issue.start,issue.end),"1.2")
assert.equal(score("4\tflash\t0.7").cues[0].intensity,0.7)
assert.deepEqual(scan("1\t+ 2"),lex("1\t+ 2").tokens.map(({kind,value,span})=>({kind,value,start:span.start,end:span.end})))

const parse=compile("expression")
if(parse){
 for(const [expr,want] of [["2+3*4",14],["(2 + 3) * (7 - 4)",15],["12.5/2",6.25],["8/4/2",1],["9-3-2",4]]){
  const result=parse(scan(expr))
  assert.equal(result.error,"")
  assert.equal(result.value,want)
  console.log(expr,"=",want)
 }
 for(const [expr,pos] of [["1/0",1],["(2+3",0],["2+",2],["1 2",2],["1)",1],["",0]]){
  const result=parse(scan(expr))
  assert.ok(result.error)
  assert.equal(result.start,pos)
 }
}

if(process.env.SIMON_COSTS && parse)for(const n of [4,8,16,32]){
 const expr=Array(n).fill('1').join('+')
 console.log('terms',n)
 try{assert.equal(parse(scan(expr)).value,n)}catch(e){console.error(e.message);process.exitCode=1}
}
