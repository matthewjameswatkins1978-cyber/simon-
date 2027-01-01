// Profiler-only SIMON handlers. They reuse the accepted scanner, parser and
// index functions from parse.simon and the resolver from resolver.simon.
export const parseStageSkin = `
type ProfScan={tokens:list<Token>}
type ProfScanDigest={tokens:num}
type ProfParse={tokens:list<Token>,events:list<Event>,ok:bool,problem:text,offset:num}
type ProfDigest={tokens:num,events:num,nodes:num,ok:bool,problem:text,offset:num}
type ProfIndex={tokens:list<Token>,ok:bool,problem:text,offset:num,index:Index}
on profile_scan(ev:{source:text})->{state:ProfScan,actions:list<action>} {
 let ts=tokenize(ev.source)
 {state:{tokens:ts},actions:[]}
}
on profile_scan_eval(ev:{source:text})->{state:ProfScanDigest,actions:list<action>} {
 let ts=tokenize(ev.source)
 {state:{tokens:len(ts)},actions:[]}
}
on profile_parse(ev:{source:text})->{state:ProfParse,actions:list<action>} {
 let ts=tokenize(ev.source)
 let init={tokens:ts,i:0,pending:["Program"],delims:slice(["expr"],0,0)}
 let res=collect_steps(min(64*len(ts)+8,400000),init,step)
 let ok=res.finished && res.value.i==len(ts)
 let fin=at_or(ts,res.value.i,at(ts,len(ts)-1))
 let pr=if ok {""} else {if fin.kind=="invalid" {"invalid token"} else {if res.finished {at(res.items,len(res.items)-1).name} else {"parser step limit"}}}
 {state:{tokens:ts,events:res.items,ok:ok,problem:pr,offset:fin.start},actions:[]}
}
on profile_parse_eval(ev:{source:text})->{state:ProfDigest,actions:list<action>} {
 let ts=tokenize(ev.source)
 let init={tokens:ts,i:0,pending:["Program"],delims:slice(["expr"],0,0)}
 let res=collect_steps(min(64*len(ts)+8,400000),init,step)
 let ok=res.finished && res.value.i==len(ts)
 let fin=at_or(ts,res.value.i,at(ts,len(ts)-1))
 let pr=if ok {""} else {if fin.kind=="invalid" {"invalid token"} else {if res.finished {at(res.items,len(res.items)-1).name} else {"parser step limit"}}}
 {state:{tokens:len(ts),events:len(res.items),nodes:0,ok:ok,problem:pr,offset:fin.start},actions:[]}
}
on profile_index(ev:{source:text})->{state:ProfIndex,actions:list<action>} {
 let ts=tokenize(ev.source)
 let init={tokens:ts,i:0,pending:["Program"],delims:slice(["expr"],0,0)}
 let res=collect_steps(min(64*len(ts)+8,400000),init,step)
 let ok=res.finished && res.value.i==len(ts)
 let fin=at_or(ts,res.value.i,at(ts,len(ts)-1))
 let pr=if ok {""} else {if fin.kind=="invalid" {"invalid token"} else {if res.finished {at(res.items,len(res.items)-1).name} else {"parser step limit"}}}
 let ix=if ok {build_index(ts,res.items)} else {empty_index(ts)}
 {state:{tokens:ts,ok:ok,problem:pr,offset:fin.start,index:ix},actions:[]}
}
on profile_index_eval(ev:{source:text})->{state:ProfDigest,actions:list<action>} {
 let ts=tokenize(ev.source)
 let init={tokens:ts,i:0,pending:["Program"],delims:slice(["expr"],0,0)}
 let res=collect_steps(min(64*len(ts)+8,400000),init,step)
 let ok=res.finished && res.value.i==len(ts)
 let fin=at_or(ts,res.value.i,at(ts,len(ts)-1))
 let pr=if ok {""} else {if fin.kind=="invalid" {"invalid token"} else {if res.finished {at(res.items,len(res.items)-1).name} else {"parser step limit"}}}
 let ix=if ok {build_index(ts,res.items)} else {empty_index(ts)}
 {state:{tokens:len(ts),events:len(res.items),nodes:ix.nodeCount,ok:ok,problem:pr,offset:fin.start},actions:[]}
}
on profile_full_eval(ev:{source:text})->{state:ProfDigest,actions:list<action>} {
 let ts=tokenize(ev.source)
 let init={tokens:ts,i:0,pending:["Program"],delims:slice(["expr"],0,0)}
 let res=collect_steps(min(64*len(ts)+8,400000),init,step)
 let ok=res.finished && res.value.i==len(ts)
 let fin=at_or(ts,res.value.i,at(ts,len(ts)-1))
 let pr=if ok {""} else {if fin.kind=="invalid" {"invalid token"} else {if res.finished {at(res.items,len(res.items)-1).name} else {"parser step limit"}}}
 let ix=if ok {build_index(ts,res.items)} else {empty_index(ts)}
 {state:{tokens:len(ts),events:len(res.items),nodes:ix.nodeCount,ok:ok,problem:pr,offset:fin.start},actions:[]}
}
on profile_noop(ev:{source:text})->{state:ProfDigest,actions:list<action>} {
 {state:{tokens:0,events:0,nodes:0,ok:true,problem:"",offset:0},actions:[]}
}
`;

export const resolveStageSkin = `
type ProfResolveDigest={scopes:num,decls:num,refs:num,errs:num,valid:bool}
on profile_resolve_eval(ev:{source:text})->{state:ProfResolveDigest,actions:list<action>} {
 let tk=tokenize(ev.source)
 let init={tokens:tk,i:0,pending:["Program"],delims:slice(["expr"],0,0)}
 let pr=collect_steps(min(64*len(tk)+8,400000),init,step)
 let ok=pr.finished && pr.value.i==len(tk)
 let ix=if ok {build_index(tk,pr.items)} else {empty_index(tk)}
 let b=if ok && ix.valid {buildres(tk,ix,ev.source)} else {emptyres()}
 {state:{scopes:len(b.scopes),decls:len(b.decls),refs:len(b.refs),errs:len(b.errs),valid:b.va},actions:[]}
}
on profile_noop(ev:{source:text})->{state:ProfResolveDigest,actions:list<action>} {
 {state:{scopes:0,decls:0,refs:0,errs:0,valid:true},actions:[]}
}
`;

export const stageDefinitions = [
  {
    id: "scan",
    program: "parseProfile",
    handler: "profile_scan",
    evaluationHandler: "profile_scan_eval",
    noopHandler: "profile_noop",
    includes: "scanner/tokenizer only",
    outputShape: "tokens",
  },
  {
    id: "parse",
    program: "parseProfile",
    handler: "profile_parse",
    evaluationHandler: "profile_parse_eval",
    noopHandler: "profile_noop",
    includes: "scanner + parser, tokens + events, no index",
    outputShape: "tokens, events, parse decision/offset",
  },
  {
    id: "index-no-events",
    program: "parseProfile",
    handler: "profile_index",
    evaluationHandler: "profile_index_eval",
    noopHandler: "profile_noop",
    includes: "scanner + parser + index build, events omitted from returned state",
    outputShape: "tokens, index, parse decision/offset (no events field)",
  },
  {
    id: "full",
    program: "parseProfile",
    handler: "parse",
    evaluationHandler: "profile_full_eval",
    noopHandler: "profile_noop",
    includes: "accepted on parse handler: scanner + parser + index, full output",
    outputShape: "tokens, events, index, diagnostic and parse fields",
  },
  {
    id: "resolve",
    program: "resolveProfile",
    handler: "resolve",
    evaluationHandler: "profile_resolve_eval",
    noopHandler: "profile_noop",
    includes: "accepted on resolve handler: tokenize + parse + index + buildres (resolution runs separately)",
    outputShape: "raw resolver state B (scopes, decls, refs, errs, totals, valid)",
  },
];
