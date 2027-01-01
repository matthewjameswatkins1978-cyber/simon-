// Offline PI-SIMON-008C stage handlers. They reuse the accepted parse.simon
// and resolver.simon functions; accepted handlers and callers are unchanged.
export const stageHandlerFormat = "pi-simon-008c-stage-handlers-v1";

export const stageHandlerSource = `
type StageDiagnostic={code:text,category:text,start:num,end:num,expected:text,actual:text,message:text}
type StageSyntax={tokens:list<Token>,events:list<Event>,index:Index,ok:bool,problem:text,offset:num,diagnostic:StageDiagnostic,eventsIncluded:bool}
type StageCombined={resolution:B,ok:bool,problem:text,offset:num,diagnostic:StageDiagnostic}

fn stage_parse(source:text,includeEvents:bool)->StageSyntax {
 let ts=tokenize(source)
 let init={tokens:ts,i:0,pending:["Program"],delims:slice(["expr"],0,0)}
 let res=collect_steps(min(64*len(ts)+8,400000),init,step)
 let ok=res.finished && res.value.i==len(ts)
 let fin=at_or(ts,res.value.i,at(ts,len(ts)-1))
 let pr=if ok {""} else {if fin.kind=="invalid" {"invalid token"} else {if res.finished {at(res.items,len(res.items)-1).name} else {"parser step limit"}}}
 let w=at_or(res.value.pending,0,"")
 let is=fin.kind=="invalid"
 let ds=fin.errorStart
 let de=fin.errorEnd
 let ac=if fin.kind=="eof" {"EOF"} else {text.slice(source,ds,de)}
 let rs=fin.reason
 let cd=if ok {""} else {if is {match rs {"escape"=>"INVALID_ESCAPE","unicode"=>"INVALID_UNICODE_ESCAPE","unterminated"=>"UNTERMINATED_STRING","number"=>"INVALID_NUMBER","rational"=>"INVALID_RATIONAL",_=>"INVALID_TOKEN"}} else {if !res.finished {"STEP_LIMIT"} else {if w=="unsupported syntax" {"UNSUPPORTED_SYNTAX"} else {if w=="valid syntax" {"INVALID_SYNTAX"} else {"UNEXPECTED_TOKEN"}}}}}
 let cat=if ok {""} else {if is {"scanner"} else {if !res.finished {"budget"} else {if w=="unsupported syntax" {"unsupported"} else {"parser"}}}}
 let ex=if ok {""} else {if is {"valid token"} else {if !res.finished {"parser budget"} else {if w=="unsupported syntax" {"supported syntax"} else {if w=="valid syntax" {"expression"} else {w}}}}}
 let ms=if ok {""} else {if is {if rs=="unterminated" {"Unterminated string literal"} else {if rs=="unicode" {"Malformed Unicode escape "++ac} else {if rs=="escape" {"Invalid escape sequence "++ac} else {if rs=="number" {"Invalid number "++ac} else {if rs=="rational" {"Invalid rational literal "++ac} else {"Invalid token "++ac}}}}}} else {if !res.finished {"Step limit"} else {if w=="unsupported syntax" {"Unsupported syntax"} else {"Expected "++ex++", found "++ac}}}}
 let ix=if ok {build_index(ts,res.items)} else {empty_index(ts)}
 let evs=if includeEvents {res.items} else {[]}
 {tokens:ts,events:evs,index:ix,ok:ok,problem:pr,offset:fin.start,diagnostic:{code:cd,category:cat,start:ds,end:de,expected:ex,actual:ac,message:ms},eventsIncluded:includeEvents}
}

on stage_syntax(ev:{source:text,include_events:bool})->{state:StageSyntax,actions:list<action>} {
 let s=stage_parse(ev.source,ev.include_events)
 {state:s,actions:[]}
}

on stage_resolve(ev:{source:text,tokens:list<Token>,index:Index})->{state:B,actions:list<action>} {
 let ok=ev.index.valid && ev.index.tokenCount==len(ev.tokens) && ev.index.nodeCount==len(ev.index.nodes)
 let b=if ok {buildres(ev.tokens,ev.index,ev.source)} else {emptyres()}
 {state:b,actions:[]}
}

on stage_combined(ev:{source:text})->{state:StageCombined,actions:list<action>} {
 let s=stage_parse(ev.source,false)
 let b=if s.ok && s.index.valid {buildres(s.tokens,s.index,ev.source)} else {emptyres()}
 {state:{resolution:b,ok:s.ok,problem:s.problem,offset:s.offset,diagnostic:s.diagnostic},actions:[]}
}
`;
