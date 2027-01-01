// Isolated profiling instrumentation for the accepted 008 source.
// This module derives a profiler-only copy in memory; accepted parse.simon,
// resolver.simon and engine.mjs are never modified.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const instrumentationFormat = "pi-simon-008a-instrumentation-v1";

const readSelf = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const lf = (text) => text.replace(/\r\n/g, "\n");

function replaceOnce(text, oldText, newText, label) {
  const first = text.indexOf(oldText);
  if (first < 0) throw Error("Instrumentation anchor missing: " + label);
  if (text.indexOf(oldText, first + 1) >= 0) throw Error("Instrumentation anchor duplicated: " + label);
  return text.slice(0, first) + newText + text.slice(first + oldText.length);
}

function replaceStepBlock(text, oldText, newText, label) {
  return replaceOnce(text, oldText, newText, label);
}

export function instrumentParseSource(parseText) {
  let text = lf(parseText);
  text = replaceOnce(text,
    "type Parse={tokens:list<Token>,i:num,pending:list<text>,delims:list<text>}",
    "type Parse={tokens:list<Token>,i:num,pending:list<text>,delims:list<text>,pc:num,pe:num}",
    "Parse counters");
  text = replaceOnce(text,
    " let rest=slice(p.pending,1,len(p.pending))",
    " let rest=slice(p.pending,1,len(p.pending))\n let pbase={..p,pc:p.pc+1,pe:p.pe+if len(p.pending)>1 {len(p.pending)-1} else {0}}",
    "step pending slice counter");
  text = replaceOnce(text,
    "  {done:false,value:{..p,pending:rest},emit:[event]}",
    "  {done:false,value:{..pbase,pending:rest},emit:[event]}",
    "step close branch counters");
  text = replaceOnce(text,
    "  {done:r==\"eof\",value:{..p,i:p.i+1,pending:rest,delims:delims},emit:[{name:\"token\",index:p.i}]}",
    "  {done:r==\"eof\",value:{..pbase,i:p.i+1,pending:rest,delims:delims},emit:[{name:\"token\",index:p.i}]}",
    "step token branch counters");
  text = replaceStepBlock(text,
`  if node(r) {
   let pending=concat(rhs,concat(["close"],rest))
   {done:false,value:{..p,pending:pending,delims:delims},emit:[event]}
  } else {
   {done:false,value:{..p,pending:concat(rhs,rest),delims:delims},emit:[]}
  }`,
`  if node(r) {
   let rc=concat(["close"],rest)
   let pending=concat(rhs,rc)
   {done:false,value:{..pbase,pc:pbase.pc+2,pe:pbase.pe+len(rhs)+2*len(rest)+2,pending:pending,delims:delims},emit:[event]}
  } else {
   let pending=concat(rhs,rest)
   {done:false,value:{..pbase,pc:pbase.pc+1,pe:pbase.pe+len(rhs)+len(rest),pending:pending,delims:delims},emit:[]}
  }`,
    "step expansion counters");
  text = replaceOnce(text,
    "  {done:true,value:p,emit:[{name:\"expected \"++r,index:p.i}]}",
    "  {done:true,value:pbase,emit:[{name:\"expected \"++r,index:p.i}]}",
    "step error branch counters");
  text = replaceOnce(text,
    "type Index={nodes:list<IndexNode>,valid:bool,errors:list<text>,root:num,nodeCount:num,tokenCount:num}",
    "type Index={nodes:list<IndexNode>,valid:bool,errors:list<text>,root:num,nodeCount:num,tokenCount:num,rc:num,re:num,bc:num,be:num}",
    "Index counters");
  text = replaceOnce(text,
    "type RevState={events:list<Event>,tokens:list<Token>,i:num,nextToken:num,stack:list<num>,valid:bool,err:text}",
    "type RevState={events:list<Event>,tokens:list<Token>,i:num,nextToken:num,stack:list<num>,valid:bool,err:text,sc:num,se:num}",
    "RevState counters");
  text = replaceOnce(text,
    "type IndexState={raws:list<RawNode>,tokens:list<Token>,i:num,stack:list<IndexFrame>,rootNext:num,coverageEnd:num,valid:bool,err:text}",
    "type IndexState={raws:list<RawNode>,tokens:list<Token>,i:num,stack:list<IndexFrame>,rootNext:num,coverageEnd:num,valid:bool,err:text,sc:num,se:num}",
    "IndexState counters");
  text = replaceOnce(text,
    "    {done:false,value:{..s,i:s.i-1,stack:concat(s.stack,[ev.index])},emit:[]}",
    "    {done:false,value:{..s,i:s.i-1,stack:concat(s.stack,[ev.index]),sc:s.sc+1,se:s.se+len(s.stack)+1},emit:[]}",
    "index reverse push counters");
  text = replaceOnce(text,
    "    {done:false,value:{..s,i:s.i-1,stack:slice(s.stack,0,len(s.stack)-1),valid:s.valid && ok,err:if s.err==\"\" && !ok {\"empty node token interval\"} else {s.err}},emit:[raw]}",
    "    {done:false,value:{..s,i:s.i-1,stack:slice(s.stack,0,len(s.stack)-1),valid:s.valid && ok,err:if s.err==\"\" && !ok {\"empty node token interval\"} else {s.err},sc:s.sc+1,se:s.se+if len(s.stack)>1 {len(s.stack)-1} else {0}},emit:[raw]}",
    "index reverse pop counters");
  text = replaceStepBlock(text,
`fn index_build_step(s:IndexState)->IndexStep {
 if s.i>=len(s.raws) {{done:true,value:s,emit:[]}} else {
  let b=index_build_one(s,at(s.raws,s.i),s.i)
  {done:false,value:{..s,i:s.i+1,stack:b.stack,rootNext:b.rootNext,coverageEnd:b.coverageEnd,valid:b.valid,err:b.err},emit:[b.node]}
 }
}`,
`fn index_build_step(s:IndexState)->IndexStep {
 if s.i>=len(s.raws) {{done:true,value:s,emit:[]}} else {
  let raw=at(s.raws,s.i)
  let n=len(s.tokens)
  let d=raw.depth
  let basic=d>=0 && raw.startToken>=0 && raw.endToken>raw.startToken && raw.endToken<=n-1
  let have=d<=len(s.stack)
  let cop=if d==0 {1} else {if basic && have {4} else {0}}
  let cel=if d==0 {1} else {if basic && have {4*d} else {0}}
  let b=index_build_one(s,raw,s.i)
  {done:false,value:{..s,i:s.i+1,stack:b.stack,rootNext:b.rootNext,coverageEnd:b.coverageEnd,valid:b.valid,err:b.err,sc:s.sc+cop,se:s.se+cel},emit:[b.node]}
 }
}`,
    "index build stack copy counters");
  text = replaceOnce(text,
    " let rev=collect_steps(len(events)+1,{events:events,tokens:tokens,i:len(events)-1,nextToken:len(tokens)-1,stack:no_nums(),valid:true,err:\"\"},index_rev_step)",
    " let rev=collect_steps(len(events)+1,{events:events,tokens:tokens,i:len(events)-1,nextToken:len(tokens)-1,stack:no_nums(),valid:true,err:\"\",sc:0,se:0},index_rev_step)",
    "index reverse init counters");
  text = replaceOnce(text,
    " let bld=collect_steps(len(pre)+1,{raws:pre,tokens:tokens,i:0,stack:no_frames(),rootNext:0,coverageEnd:0,valid:true,err:\"\"},index_build_step)",
    " let bld=collect_steps(len(pre)+1,{raws:pre,tokens:tokens,i:0,stack:no_frames(),rootNext:0,coverageEnd:0,valid:true,err:\"\",sc:0,se:0},index_build_step)",
    "index build init counters");
  text = replaceOnce(text,
    " {nodes:bld.items,valid:ok,errors:if ok {skip()} else {[err]},root:-1,nodeCount:len(bld.items),tokenCount:len(tokens)}",
    " {nodes:bld.items,valid:ok,errors:if ok {skip()} else {[err]},root:-1,nodeCount:len(bld.items),tokenCount:len(tokens),rc:rev.value.sc,re:rev.value.se,bc:bld.value.sc,be:bld.value.se}",
    "build_index counters result");
  text = replaceOnce(text,
    " {nodes:no_nodes(),valid:false,errors:[\"parse failed\"],root:-1,nodeCount:0,tokenCount:len(tokens)}",
    " {nodes:no_nodes(),valid:false,errors:[\"parse failed\"],root:-1,nodeCount:0,tokenCount:len(tokens),rc:0,re:0,bc:0,be:0}",
    "empty_index counters result");
  text = replaceOnce(text,
    " let init={tokens:ts,i:0,pending:[\"Program\"],delims:slice([\"expr\"],0,0)}",
    " let init={tokens:ts,i:0,pending:[\"Program\"],delims:slice([\"expr\"],0,0),pc:0,pe:0}",
    "parse handler init counters");
  return text;
}

export function instrumentResolverSource(resolverText) {
  let text = lf(resolverText);
  text = replaceOnce(text,
    " let init={tokens:tk,i:0,pending:[\"Program\"],delims:slice([\"expr\"],0,0)}",
    " let init={tokens:tk,i:0,pending:[\"Program\"],delims:slice([\"expr\"],0,0),pc:0,pe:0}",
    "resolve handler init counters");
  return text;
}

export const countSkinSource = `
type ProfCount={tokens:num,events:num,nodes:num,ok:bool,problem:text,pc:num,pe:num,rc:num,re:num,bc:num,be:num}
type ProfCountResolve={tokens:num,events:num,nodes:num,ok:bool,pc:num,pe:num,rc:num,re:num,bc:num,be:num,refs:num,errors:num,valid:bool}
on profile_count_scan(ev:{source:text})->{state:ProfCount,actions:list<action>} {
 let ts=tokenize(ev.source)
 {state:{tokens:len(ts),events:0,nodes:0,ok:true,problem:"",pc:0,pe:0,rc:0,re:0,bc:0,be:0},actions:[]}
}
on profile_count_parse(ev:{source:text})->{state:ProfCount,actions:list<action>} {
 let ts=tokenize(ev.source)
 let init={tokens:ts,i:0,pending:["Program"],delims:slice(["expr"],0,0),pc:0,pe:0}
 let res=collect_steps(min(64*len(ts)+8,400000),init,step)
 let ok=res.finished && res.value.i==len(ts)
 {state:{tokens:len(ts),events:len(res.items),nodes:0,ok:ok,problem:"",pc:res.value.pc,pe:res.value.pe,rc:0,re:0,bc:0,be:0},actions:[]}
}
on profile_count_index(ev:{source:text})->{state:ProfCount,actions:list<action>} {
 let ts=tokenize(ev.source)
 let init={tokens:ts,i:0,pending:["Program"],delims:slice(["expr"],0,0),pc:0,pe:0}
 let res=collect_steps(min(64*len(ts)+8,400000),init,step)
 let ok=res.finished && res.value.i==len(ts)
 let ix=if ok {build_index(ts,res.items)} else {empty_index(ts)}
 {state:{tokens:len(ts),events:len(res.items),nodes:ix.nodeCount,ok:ok,problem:"",pc:res.value.pc,pe:res.value.pe,rc:ix.rc,re:ix.re,bc:ix.bc,be:ix.be},actions:[]}
}
on profile_count_resolve(ev:{source:text})->{state:ProfCountResolve,actions:list<action>} {
 let tk=tokenize(ev.source)
 let init={tokens:tk,i:0,pending:["Program"],delims:slice(["expr"],0,0),pc:0,pe:0}
 let pr=collect_steps(min(64*len(tk)+8,400000),init,step)
 let ok=pr.finished && pr.value.i==len(tk)
 let ix=if ok {build_index(tk,pr.items)} else {empty_index(tk)}
 let b=if ok && ix.valid {buildres(tk,ix,ev.source)} else {emptyres()}
 {state:{tokens:len(tk),events:len(pr.items),nodes:ix.nodeCount,ok:ok && ix.valid,pc:pr.value.pc,pe:pr.value.pe,rc:ix.rc,re:ix.re,bc:ix.bc,be:ix.be,refs:len(b.refs),errors:len(b.errs),valid:b.va},actions:[]}
}
`;

export function buildInstrumentedProgramSource(parseText = readSelf("parse.simon"), resolverText = readSelf("resolver.simon")) {
  return instrumentParseSource(parseText) + "\n" + instrumentResolverSource(resolverText) + "\n" + countSkinSource;
}

export const instrumentationCaveats = [
  "Copy counters instrument only a profiler-only LF-normalised source copy; accepted parse.simon, resolver.simon and engine.mjs remain untouched.",
  "pc counts parser pending-list slice/concat operations; pe counts pending-list elements copied/constructed by those operations.",
  "rc/re count index reverse-pass stack push/pop operations and elements copied; bc/be count index build-pass stack slice/concat operations and elements copied (trimmed slice plus new-stack materialisation).",
  "Counter overhead is not included in the timed benchmark rows; counters are collected separately for each fixture and share no production path.",
];
