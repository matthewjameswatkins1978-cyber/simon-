import {checkPure,plan} from '../../dist/src/runtime.js'
import {STD_COLLECTIONS,STD_TEXT} from '../../dist/src/stdlib/index.js'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
const file=name=>readFileSync(new URL(name+'.simon',import.meta.url),'utf8')
const music=checkPure(file('branches'),{recursionDepth:12,libraries:[STD_COLLECTIONS]})
assert.equal(music.status,'valid',JSON.stringify(music.diagnostics))
const phrase=plan(music,'play',{})
assert.ok(phrase.ok,JSON.stringify(phrase))
assert.deepEqual(phrase.state.notes.map(n=>n.velocity),[1,.75,.5625,.5625,.75])
assert.deepEqual(phrase.state.palette,['amber','cobalt','ivory'])
console.log('Branching phrase passed')
if(process.argv.includes('--compare')){
 const old=execFileSync('git',['show','3bf837e:examples/plusplus/lexer.simon'],{encoding:'utf8'})
 const versions=[old,file('lexer')].map(s=>checkPure(s,{libraries:[STD_TEXT]}))
 for(const terms of [4,8,16,32,64]){
  const source=Array(terms).fill('1').join('+')
  const run=c=>plan(c,'parse',{source})
  const pair=versions.map(run)
  for(const p of pair)assert.ok(p.ok,JSON.stringify(p))
  assert.deepEqual(pair[0].state,pair[1].state)
  const times=[[],[]]
  for(let round=0;round<15;round++)for(const i of [round%2,1-round%2]){
   const start=performance.now()
   for(let j=0;j<8;j++)run(versions[i])
   if(round>=4)times[i].push((performance.now()-start)/8)
  }
  console.log({terms,fuel:pair.map(p=>p.metrics.fuelUsed),medianMs:times.map(t=>t.sort((a,b)=>a-b)[5].toFixed(3))})
 }
}