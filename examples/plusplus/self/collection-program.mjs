// Offline PI-SIMON-008D collection experiment programme.
// No accepted parser, resolver, runtime, reader-limit or host-permission changes.
import { checkPure } from "../../../dist/src/runtime.js";
import { STD_TEXT } from "../../../dist/src/stdlib/text.js";
import { limits as baseLimits } from "./engine.mjs";

export const COLLECTION_FORMAT = "pi-simon-008d-collection-report-v1";
export const COLLECTION_STRATEGIES = ["existing", "tail-stack", "small-flat", "vector32"];
export const APPEND_STRATEGIES = ["existing", "builder", "tail-stack-reverse", "vector32", "small-flat"];
export const COLLECTION_MODES = ["pending", "index", "append", "branch", "bounds"];
export const FLAT_CAPACITY = 64;
export const TAIL_CHUNK = 16;
export const VECTOR_BRANCH = 32;

// Fixture-derived traces are larger than the default 65,536-byte action payload.
// This override is local to the offline benchmark driver; DEFAULT_LIMITS and all
// reader/live limits remain unchanged.
export const collectionLimits = Object.freeze({
  ...baseLimits,
  maxActionPayloadBytes: baseLimits.maxStateBytes,
});

export const collectionProgramSource = `
type Summary={ok:bool,reason:text,size:num,top:num,copied:num,checksum:num,items:list<num>,oldItems:list<num>,newItems:list<num>,oldSum:num,newSum:num}
fn no_nums()->list<num> { [] }
fn no_chunks()->list<list<num>> { [] }
fn no_n1()->list<list<num>> { [] }
fn no_n2()->list<list<list<num>>> { [] }
fn no_l4()->list<list<list<list<num>>>> { [] }
fn addnum(a:num,b:num)->num {a+b}
fn sum_list(l:list<num>)->num {fold(l,0,addnum)}
fn mk_summary(ok:bool,reason:text,size:num,top:num,copied:num,checksum:num,items:list<num>)->Summary {
 {ok:ok,reason:reason,size:size,top:top,copied:copied,checksum:checksum,items:items,oldItems:no_nums(),newItems:no_nums(),oldSum:0,newSum:0}
}
fn mk_branch(ok:bool,reason:text,size:num,copied:num,oldSum:num,newSum:num,oldItems:list<num>,newItems:list<num>)->Summary {
 {ok:ok,reason:reason,size:size,top:-1,copied:copied,checksum:0,items:no_nums(),oldItems:oldItems,newItems:newItems,oldSum:oldSum,newSum:newSum}
}
fn push_vals(a:num,n:num)->list<num> {
 match n {
  0 => no_nums(),
  1 => [a],
  2 => [a,a+1],
  3 => [a,a+1,a+2],
  4 => [a,a+1,a+2,a+3],
  5 => [a,a+1,a+2,a+3,a+4],
  6 => [a,a+1,a+2,a+3,a+4,a+5],
  7 => [a,a+1,a+2,a+3,a+4,a+5,a+6],
  _ => no_nums()
 }
}
type DomainCheck={ok:bool,why:text}
type DSt={ops:list<num>,i:num,depth:num,ok:bool,why:text}
type DStep={done:bool,value:DSt}
fn domain_step(s:DSt)->DStep {
 if !s.ok || s.i>=len(s.ops) {{done:true,value:s}} else {
  let n=at(s.ops,s.i)
  if n<0 || n>7 || n!=floor(n) {
   {done:true,value:{..s,ok:false,why:"PENDING_PUSH_OUT_OF_RANGE"}}
  } else {
   let d=s.depth-1
   if d<0 {{done:true,value:{..s,ok:false,why:"PENDING_UNDERFLOW"}}}
   else {{done:false,value:{..s,i:s.i+1,depth:d+n}}}
  }
 }
}
fn validate_pending(ops:list<num>)->DomainCheck {
 let r=run_steps(len(ops)+1,{ops:ops,i:0,depth:1,ok:true,why:""},domain_step)
 {ok:r.value.ok,why:r.value.why}
}
type ICheck={ok:bool,why:text}
type ISt={ops:list<num>,i:num,size:num,ok:bool,why:text}
type IStep={done:bool,value:ISt}
fn index_domain_step(s:ISt)->IStep {
 if !s.ok || s.i>=len(s.ops) {{done:true,value:s}} else {
  let d=at(s.ops,s.i)
  if d<0 || d!=floor(d) || d>s.size {
   {done:true,value:{..s,ok:false,why:"INDEX_DEPTH_OUT_OF_RANGE"}}
  } else {
   {done:false,value:{..s,i:s.i+1,size:if d==0 {1} else {d+1}}}
  }
 }
}
fn validate_index(ops:list<num>)->ICheck {
 let r=run_steps(len(ops)+1,{ops:ops,i:0,size:0,ok:true,why:""},index_domain_step)
 {ok:r.value.ok,why:r.value.why}
}
type BCheck={ok:bool,why:text}
fn validate_branch(ops:list<num>)->BCheck {
 let n=at_or(ops,0,0)
 let u=at_or(ops,1,0)
 if n<0 || n!=floor(n) {
  {ok:false,why:"BRANCH_SIZE_INVALID"}
 } else {
  if u<0 || u!=floor(u) || u>n {
   {ok:false,why:"BRANCH_UPDATES_OUT_OF_RANGE"}
  } else {{ok:true,why:""}}
 }
}
type SeqSt={i:num,n:num}
type SeqStep={done:bool,value:SeqSt,emit:list<num>}
fn seq_step(s:SeqSt)->SeqStep {
 if s.i>=s.n {{done:true,value:s,emit:[]}} else {{done:false,value:{..s,i:s.i+1},emit:[s.i]}}
}
fn make_seq(n:num)->list<num> {collect_steps(n+1,{i:0,n:n},seq_step).items}
type PutL={v:list<num>,cp:num}
fn list_set(l:list<num>,idx:num,val:num)->PutL {
 let left=slice(l,0,idx)
 let right=slice(l,idx+1,len(l))
 let mid=concat([val],right)
 let out=concat(left,mid)
 {v:out,cp:len(left)+len(right)+len(mid)+len(out)}
}

// ---- existing plain list: slice/concat operations ----
type PSt={ops:list<num>,stack:list<num>,i:num,next:num,cp:num}
type PStep={done:bool,value:PSt}
fn ex_pending_step(s:PSt)->PStep {
 if s.i>=len(s.ops) {{done:true,value:s}} else {
  let n=at(s.ops,s.i)
  let l=len(s.stack)
  let rest=slice(s.stack,1,l)
  let cp0=s.cp+if l>0 {l-1} else {0}
  if n==0 {
   {done:false,value:{..s,i:s.i+1,stack:rest,cp:cp0}}
  } else {
   let vals=push_vals(s.next,n)
   let ns=concat(vals,rest)
   let cp1=cp0+len(vals)+len(rest)
   {done:false,value:{..s,i:s.i+1,stack:ns,next:s.next+n,cp:cp1}}
  }
 }
}
fn ex_pending_replay(ops:list<num>,detail:bool)->Summary {
 let r=run_steps(len(ops)+1,{ops:ops,stack:[1],i:0,next:2,cp:0},ex_pending_step)
 let st=r.value.stack
 let top=if len(st)>0 {at(st,0)} else {-1}
 mk_summary(true,"",len(st),top,r.value.cp,sum_list(st),if detail {st} else {no_nums()})
}
fn ex_pending(ops:list<num>,detail:bool)->Summary {
 let dom=validate_pending(ops)
 if !dom.ok {
  mk_summary(false,dom.why,0,-1,0,0,no_nums())
 } else {
  ex_pending_replay(ops,detail)
 }
}
type FSt={ops:list<num>,stack:list<num>,i:num,cp:num}
type FStep={done:bool,value:FSt}
fn ex_index_step(s:FSt)->FStep {
 if s.i>=len(s.ops) {{done:true,value:s}} else {
  let d=at(s.ops,s.i)
  let id=s.i*100000
  if d==0 {
   {done:false,value:{..s,i:s.i+1,stack:[id],cp:s.cp+1}}
  } else {
   if d>len(s.stack) {
    {done:true,value:s}
   } else {
    let trimmed=slice(s.stack,0,d)
    let pf=at(trimmed,d-1)
    let left=slice(trimmed,0,d-1)
    let newParent=concat(left,[pf+1])
    let ns=concat(newParent,[id])
    let cp=s.cp+d+(d-1)+d+(d+1)
    {done:false,value:{..s,i:s.i+1,stack:ns,cp:cp}}
   }
  }
 }
}
fn ex_index_replay(ops:list<num>,detail:bool)->Summary {
 let r=run_steps(len(ops)+1,{ops:ops,stack:no_nums(),i:0,cp:0},ex_index_step)
 let st=r.value.stack
 let top=if len(st)>0 {floor(at(st,len(st)-1)/100000)} else {-1}
 mk_summary(true,"",len(st),top,r.value.cp,sum_list(st),st)
}
fn ex_index(ops:list<num>,detail:bool)->Summary {
 let dom=validate_index(ops)
 if !dom.ok {
  mk_summary(false,dom.why,0,-1,0,0,no_nums())
 } else {
  ex_index_replay(ops,detail)
 }
}
type ASt={n:num,i:num,out:list<num>,cp:num}
type AStep={done:bool,value:ASt}
fn ex_append_step(s:ASt)->AStep {
 if s.i>=s.n {{done:true,value:s}} else {
  let out=concat(s.out,[s.i])
  {done:false,value:{..s,i:s.i+1,out:out,cp:s.cp+len(s.out)+1}}
 }
}
fn ex_append(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 let r=run_steps(n+1,{n:n,i:0,out:no_nums(),cp:0},ex_append_step)
 let out=r.value.out
 let top=if len(out)>0 {at(out,len(out)-1)} else {-1}
 mk_summary(true,"",len(out),top,r.value.cp,sum_list(out),if detail {out} else {no_nums()})
}
type EBS={n:num,updates:num,k:num,old:list<num>,cur:list<num>,sum:num,cp:num}
type EBStep={done:bool,value:EBS}
fn ex_branch_step(s:EBS)->EBStep {
 if s.k>=s.updates {{done:true,value:s}} else {
  let idx=floor((s.k+1)*s.n/(s.updates+1))
  let nv=1000000+s.k
  let r=list_set(s.cur,idx,nv)
  {done:false,value:{..s,k:s.k+1,cur:r.v,sum:s.sum+nv-idx,cp:s.cp+r.cp}}
 }
}
fn ex_branch_replay(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 let u=at_or(ops,1,0)
 let old=make_seq(n)
 let bs=sum_list(old)
 let r=run_steps(u+1,{n:n,updates:u,k:0,old:old,cur:old,sum:bs,cp:n},ex_branch_step)
 mk_branch(true,"",len(r.value.cur),r.value.cp,bs,r.value.sum,if detail {r.value.old} else {no_nums()},if detail {r.value.cur} else {no_nums()})
}
fn ex_branch(ops:list<num>,detail:bool)->Summary {
 let dom=validate_branch(ops)
 if !dom.ok {
  mk_branch(false,dom.why,0,0,0,0,no_nums(),no_nums())
 } else {
  ex_branch_replay(ops,detail)
 }
}
fn ex_bounds(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 let idx=at_or(ops,1,0)
 let base=make_seq(n)
 let val=if idx>=0 && idx<len(base) {at(base,idx)} else {-1}
 let s=mk_summary(true,"",len(base),val,n,val,if detail {base} else {no_nums()})
 s
}

// ---- small flat list with capacity 64 ----
type PFSt={ops:list<num>,stack:list<num>,i:num,next:num,cp:num,bad:bool,why:text}
type PFStep={done:bool,value:PFSt}
fn fl_pending_step(s:PFSt)->PFStep {
 if s.bad || s.i>=len(s.ops) {{done:true,value:s}} else {
  let n=at(s.ops,s.i)
  let l=len(s.stack)
  let rest=slice(s.stack,1,l)
  let cp0=s.cp+if l>0 {l-1} else {0}
  if n==0 {
   {done:false,value:{..s,i:s.i+1,stack:rest,cp:cp0}}
  } else {
   let vals=push_vals(s.next,n)
   let ns=concat(vals,rest)
   if len(ns)>64 {
    {done:true,value:{..s,bad:true,why:"CAPACITY_EXCEEDED",cp:cp0+len(vals)+len(rest)}}
   } else {
    {done:false,value:{..s,i:s.i+1,stack:ns,next:s.next+n,cp:cp0+len(vals)+len(rest)}}
   }
  }
 }
}
fn fl_pending_replay(ops:list<num>,detail:bool)->Summary {
 let r=run_steps(len(ops)+1,{ops:ops,stack:[1],i:0,next:2,cp:0,bad:false,why:""},fl_pending_step)
 if r.value.bad {
  mk_summary(false,r.value.why,0,-1,r.value.cp,0,no_nums())
 } else {
  let st=r.value.stack
  let top=if len(st)>0 {at(st,0)} else {-1}
  mk_summary(true,"",len(st),top,r.value.cp,sum_list(st),if detail {st} else {no_nums()})
 }
}
fn fl_pending(ops:list<num>,detail:bool)->Summary {
 let dom=validate_pending(ops)
 if !dom.ok {
  mk_summary(false,dom.why,0,-1,0,0,no_nums())
 } else {
  fl_pending_replay(ops,detail)
 }
}
type FFSt={ops:list<num>,stack:list<num>,i:num,cp:num,bad:bool,why:text}
type FFStep={done:bool,value:FFSt}
fn fl_index_step(s:FFSt)->FFStep {
 if s.bad || s.i>=len(s.ops) {{done:true,value:s}} else {
  let d=at(s.ops,s.i)
  let id=s.i*100000
  if d==0 {
   {done:false,value:{..s,i:s.i+1,stack:[id],cp:s.cp+1}}
  } else {
   if d>=64 || d>len(s.stack) {
    {done:true,value:{..s,bad:true,why:if d>=64 {"CAPACITY_EXCEEDED"} else {"INVALID_DEPTH"}}}
   } else {
    let trimmed=slice(s.stack,0,d)
    let pf=at(trimmed,d-1)
    let left=slice(trimmed,0,d-1)
    let newParent=concat(left,[pf+1])
    let ns=concat(newParent,[id])
    let cp=s.cp+d+(d-1)+d+(d+1)
    {done:false,value:{..s,i:s.i+1,stack:ns,cp:cp}}
   }
  }
 }
}
fn fl_index_replay(ops:list<num>,detail:bool)->Summary {
 let r=run_steps(len(ops)+1,{ops:ops,stack:no_nums(),i:0,cp:0,bad:false,why:""},fl_index_step)
 if r.value.bad {
  mk_summary(false,r.value.why,0,-1,r.value.cp,0,no_nums())
 } else {
  let st=r.value.stack
  let top=if len(st)>0 {floor(at(st,len(st)-1)/100000)} else {-1}
  mk_summary(true,"",len(st),top,r.value.cp,sum_list(st),st)
 }
}
fn fl_index(ops:list<num>,detail:bool)->Summary {
 let dom=validate_index(ops)
 if !dom.ok {
  mk_summary(false,dom.why,0,-1,0,0,no_nums())
 } else {
  fl_index_replay(ops,detail)
 }
}
fn fl_append(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 if n>64 {
  mk_summary(false,"CAPACITY_EXCEEDED",0,-1,0,0,no_nums())
 } else {
  let r=run_steps(n+1,{n:n,i:0,out:no_nums(),cp:0},ex_append_step)
  let out=r.value.out
  let top=if len(out)>0 {at(out,len(out)-1)} else {-1}
  mk_summary(true,"",len(out),top,r.value.cp,sum_list(out),if detail {out} else {no_nums()})
 }
}
type FBS={n:num,updates:num,k:num,old:list<num>,cur:list<num>,sum:num,cp:num}
type FBStep={done:bool,value:FBS}
fn fl_branch_step(s:FBS)->FBStep {
 if s.k>=s.updates {{done:true,value:s}} else {
  let idx=floor((s.k+1)*s.n/(s.updates+1))
  let nv=1000000+s.k
  let r=list_set(s.cur,idx,nv)
  {done:false,value:{..s,k:s.k+1,cur:r.v,sum:s.sum+nv-idx,cp:s.cp+r.cp}}
 }
}
fn fl_branch_replay(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 let u=at_or(ops,1,0)
 if n>64 {
  mk_branch(false,"CAPACITY_EXCEEDED",0,0,0,0,no_nums(),no_nums())
 } else {
  let old=make_seq(n)
  let bs=sum_list(old)
  let r=run_steps(u+1,{n:n,updates:u,k:0,old:old,cur:old,sum:bs,cp:n},fl_branch_step)
  mk_branch(true,"",len(r.value.cur),r.value.cp,bs,r.value.sum,if detail {r.value.old} else {no_nums()},if detail {r.value.cur} else {no_nums()})
 }
}
fn fl_branch(ops:list<num>,detail:bool)->Summary {
 let dom=validate_branch(ops)
 if !dom.ok {
  mk_branch(false,dom.why,0,0,0,0,no_nums(),no_nums())
 } else {
  fl_branch_replay(ops,detail)
 }
}
fn fl_bounds(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 let idx=at_or(ops,1,0)
 if n>64 {
  mk_summary(false,"CAPACITY_EXCEEDED",0,-1,0,0,no_nums())
 } else {
  let base=make_seq(n)
  let val=if idx>=0 && idx<len(base) {at(base,idx)} else {-1}
  mk_summary(true,"",len(base),val,n,val,if detail {base} else {no_nums()})
 }
}

// ---- persistent chunked tail stack with structural sharing ----
type TS={size:num,top:list<num>,tail:list<list<num>>}
type TSP={s:TS,cp:num}
fn ts_empty()->TS {{size:0,top:no_nums(),tail:no_chunks()}}
fn ts_push(s:TS,v:num)->TSP {
 let tl=len(s.top)
 if tl<16 {
  {s:{size:s.size+1,top:concat([v],s.top),tail:s.tail},cp:tl+1}
 } else {
  {s:{size:s.size+1,top:[v],tail:concat([s.top],s.tail)},cp:len(s.tail)+2}
 }
}
fn ts_pop(s:TS)->TSP {
 if s.size==0 {
  {s:s,cp:0}
 } else {
  let tl=len(s.top)
  if tl>1 {
   {s:{size:s.size-1,top:slice(s.top,1,tl),tail:s.tail},cp:tl-1}
  } else {
   if len(s.tail)>0 {
    {s:{size:s.size-1,top:at(s.tail,0),tail:slice(s.tail,1,len(s.tail))},cp:len(s.tail)-1}
   } else {
    {s:ts_empty(),cp:0}
   }
  }
 }
}
fn ts_top(s:TS)->num {if s.size>0 {at(s.top,0)} else {-1}}
type TSM={s:TS,vals:list<num>,j:num,cp:num}
type TSMStep={done:bool,value:TSM}
fn ts_push_many_step(m:TSM)->TSMStep {
 if m.j<0 {{done:true,value:m}} else {
  let v=at(m.vals,m.j)
  let r=ts_push(m.s,v)
  {done:false,value:{..m,s:r.s,j:m.j-1,cp:m.cp+r.cp}}
 }
}
fn ts_push_many(s:TS,vals:list<num>,cp0:num)->TSM {
 run_steps(len(vals)+1,{s:s,vals:vals,j:len(vals)-1,cp:cp0},ts_push_many_step).value
}
type TSL={items:list<num>,cp:num}
fn ts_to_top(s:TS)->TSL {
 if s.size==0 {
  {items:no_nums(),cp:0}
 } else {
  let chunks=concat([s.top],s.tail)
  let items=flatten(chunks)
  {items:items,cp:1+len(s.tail)+len(items)}
 }
}
fn ts_to_bottom(s:TS)->TSL {
 let r=ts_to_top(s)
 let items=reverse(r.items)
 {items:items,cp:r.cp+len(items)}
}
fn ts_set_top(s:TS,val:num)->TSP {
 if s.size==0 {
  {s:s,cp:0}
 } else {
  let tl=len(s.top)
  let nt=if tl>1 {concat([val],slice(s.top,1,tl))} else {[val]}
  let cp=if tl>1 {2*tl-1} else {1}
  {s:{..s,top:nt},cp:cp}
 }
}
fn ts_set(s:TS,idx:num,val:num)->TSP {
 if idx<0 || idx>=s.size {
  {s:s,cp:0}
 } else {
  let pos=s.size-1-idx
  let tl=len(s.top)
  if pos<tl {
   let left=slice(s.top,0,pos)
   let right=slice(s.top,pos+1,tl)
   let mid=concat([val],right)
   let nt=concat(left,mid)
   {s:{..s,top:nt},cp:len(left)+len(right)+len(mid)+len(nt)}
  } else {
   let p=pos-tl
   let q=floor(p/16)
   let r=p%16
   let chunk=at(s.tail,q)
   let cl=len(chunk)
   let left=slice(chunk,0,r)
   let right=slice(chunk,r+1,cl)
   let mid=concat([val],right)
   let nc=concat(left,mid)
   let c1=len(left)+len(right)+len(mid)+len(nc)
   let tleft=slice(s.tail,0,q)
   let tright=slice(s.tail,q+1,len(s.tail))
   let tmid=concat([nc],tright)
   let ntail=concat(tleft,tmid)
   let c2=len(tleft)+len(tright)+len(tmid)+len(ntail)
   {s:{..s,tail:ntail},cp:c1+c2}
  }
 }
}
type TPN={s:TS,n:num,cp:num}
type TPNStep={done:bool,value:TPN}
fn ts_pop_n_step(m:TPN)->TPNStep {
 if m.n<=0 {{done:true,value:m}} else {
  let r=ts_pop(m.s)
  {done:false,value:{..m,s:r.s,n:m.n-1,cp:m.cp+r.cp}}
 }
}
fn ts_truncate(s:TS,keep:num,cp0:num)->TSP {
 if keep>=s.size {{s:s,cp:cp0}} else {
  let r=run_steps(s.size-keep+1,{s:s,n:s.size-keep,cp:cp0},ts_pop_n_step).value
  {s:r.s,cp:r.cp}
 }
}
fn ts_get(s:TS,idx:num)->num {
 if idx<0 || idx>=s.size {
  -1
 } else {
  let pos=s.size-1-idx
  let tl=len(s.top)
  if pos<tl {
   at(s.top,pos)
  } else {
   let p=pos-tl
   let q=floor(p/16)
   let r=p%16
   at(at(s.tail,q),r)
  }
 }
}
type TPSt={ops:list<num>,s:TS,i:num,next:num,cp:num}
type TPStep={done:bool,value:TPSt}
fn ts_pending_step(s:TPSt)->TPStep {
 if s.i>=len(s.ops) {{done:true,value:s}} else {
  let n=at(s.ops,s.i)
  let pop=ts_pop(s.s)
  if n==0 {
   {done:false,value:{..s,i:s.i+1,s:pop.s,cp:s.cp+pop.cp}}
  } else {
   let vals=push_vals(s.next,n)
   let pm=ts_push_many(pop.s,vals,s.cp+pop.cp)
   {done:false,value:{..s,i:s.i+1,s:pm.s,next:s.next+n,cp:pm.cp}}
  }
 }
}
fn ts_pending_replay(ops:list<num>,detail:bool)->Summary {
 let r=run_steps(len(ops)+1,{ops:ops,s:{size:1,top:[1],tail:no_chunks()},i:0,next:2,cp:0},ts_pending_step)
 let mat=ts_to_top(r.value.s)
 let top=if len(mat.items)>0 {at(mat.items,0)} else {-1}
 mk_summary(true,"",r.value.s.size,top,r.value.cp+mat.cp,sum_list(mat.items),if detail {mat.items} else {no_nums()})
}
fn ts_pending(ops:list<num>,detail:bool)->Summary {
 let dom=validate_pending(ops)
 if !dom.ok {
  mk_summary(false,dom.why,0,-1,0,0,no_nums())
 } else {
  ts_pending_replay(ops,detail)
 }
}
type TFSt={ops:list<num>,s:TS,i:num,cp:num}
type TFStep={done:bool,value:TFSt}
fn ts_index_step(s:TFSt)->TFStep {
 if s.i>=len(s.ops) {{done:true,value:s}} else {
  let d=at(s.ops,s.i)
  let id=s.i*100000
  if d==0 {
   {done:false,value:{..s,i:s.i+1,s:{size:1,top:[id],tail:no_chunks()},cp:s.cp+1}}
  } else {
   if d>s.s.size {
    {done:true,value:s}
   } else {
    let tr=ts_truncate(s.s,d,s.cp)
    let up=ts_set_top(tr.s,at(tr.s.top,0)+1)
    let pu=ts_push(up.s,id)
    {done:false,value:{..s,i:s.i+1,s:pu.s,cp:tr.cp+up.cp+pu.cp}}
   }
  }
 }
}
fn ts_index_replay(ops:list<num>,detail:bool)->Summary {
 let r=run_steps(len(ops)+1,{ops:ops,s:ts_empty(),i:0,cp:0},ts_index_step)
 let mat=ts_to_bottom(r.value.s)
 let top=if len(mat.items)>0 {floor(at(mat.items,len(mat.items)-1)/100000)} else {-1}
 mk_summary(true,"",len(mat.items),top,r.value.cp+mat.cp,sum_list(mat.items),mat.items)
}
fn ts_index(ops:list<num>,detail:bool)->Summary {
 let dom=validate_index(ops)
 if !dom.ok {
  mk_summary(false,dom.why,0,-1,0,0,no_nums())
 } else {
  ts_index_replay(ops,detail)
 }
}
type TASt={n:num,i:num,s:TS,cp:num}
type TAStep={done:bool,value:TASt}
fn ts_append_step(s:TASt)->TAStep {
 if s.i>=s.n {{done:true,value:s}} else {
  let r=ts_push(s.s,s.i)
  {done:false,value:{..s,i:s.i+1,s:r.s,cp:s.cp+r.cp}}
 }
}
fn ts_append(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 let r=run_steps(n+1,{n:n,i:0,s:ts_empty(),cp:0},ts_append_step)
 let mat=ts_to_bottom(r.value.s)
 let top=if len(mat.items)>0 {at(mat.items,len(mat.items)-1)} else {-1}
 mk_summary(true,"",len(mat.items),top,r.value.cp+mat.cp,sum_list(mat.items),if detail {mat.items} else {no_nums()})
}
type TSQ={n:num,i:num,s:TS,cp:num}
type TSQStep={done:bool,value:TSQ}
fn ts_seq_step(q:TSQ)->TSQStep {
 if q.i>=q.n {{done:true,value:q}} else {
  let r=ts_push(q.s,q.i)
  {done:false,value:{..q,i:q.i+1,s:r.s,cp:q.cp+r.cp}}
 }
}
fn ts_seq(n:num)->TSQ {
 run_steps(n+1,{n:n,i:0,s:ts_empty(),cp:0},ts_seq_step).value
}
type TBS={n:num,updates:num,k:num,old:TS,cur:TS,sum:num,cp:num}
type TBStep={done:bool,value:TBS}
fn ts_branch_step(s:TBS)->TBStep {
 if s.k>=s.updates {{done:true,value:s}} else {
  let idx=floor((s.k+1)*s.n/(s.updates+1))
  let nv=1000000+s.k
  let r=ts_set(s.cur,idx,nv)
  {done:false,value:{..s,k:s.k+1,cur:r.s,sum:s.sum+nv-idx,cp:s.cp+r.cp}}
 }
}
fn ts_branch_replay(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 let u=at_or(ops,1,0)
 let b=ts_seq(n)
 let bs=n*(n-1)/2
 let r=run_steps(u+1,{n:n,updates:u,k:0,old:b.s,cur:b.s,sum:bs,cp:b.cp},ts_branch_step)
 let oi=if detail {ts_to_bottom(r.value.old).items} else {no_nums()}
 let ni=if detail {ts_to_bottom(r.value.cur).items} else {no_nums()}
 mk_branch(true,"",n,r.value.cp,bs,r.value.sum,oi,ni)
}
fn ts_branch(ops:list<num>,detail:bool)->Summary {
 let dom=validate_branch(ops)
 if !dom.ok {
  mk_branch(false,dom.why,0,0,0,0,no_nums(),no_nums())
 } else {
  ts_branch_replay(ops,detail)
 }
}
fn ts_bounds(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 let idx=at_or(ops,1,0)
 let b=ts_seq(n)
 let val=ts_get(b.s,idx)
 let items=if detail {ts_to_bottom(b.s).items} else {no_nums()}
 mk_summary(true,"",n,val,b.cp,val,items)
}

// ---- persistent 32-way vector (4 levels, 32^4 capacity) ----
type Vec={size:num,root:list<list<list<list<num>>>>}
type PutN1={v:list<list<num>>,cp:num}
type PutN2={v:list<list<list<num>>>,cp:num}
type PutR={v:list<list<list<list<num>>>>,cp:num}
type PutVec={v:Vec,cp:num}
fn v_empty()->Vec {{size:0,root:no_l4()}}
fn put_leaf(l:list<num>,idx:num,val:num)->PutL {
 if idx==len(l) {
  {v:concat(l,[val]),cp:len(l)+1}
 } else {
  if idx<len(l) {
   let left=slice(l,0,idx)
   let right=slice(l,idx+1,len(l))
   let mid=concat([val],right)
   let out=concat(left,mid)
   {v:out,cp:len(left)+len(right)+len(mid)+len(out)}
  } else {{v:l,cp:0}}
 }
}
fn put_n1(l:list<list<num>>,idx:num,val:list<num>)->PutN1 {
 if idx==len(l) {
  {v:concat(l,[val]),cp:len(l)+1}
 } else {
  if idx<len(l) {
   let left=slice(l,0,idx)
   let right=slice(l,idx+1,len(l))
   let mid=concat([val],right)
   let out=concat(left,mid)
   {v:out,cp:len(left)+len(right)+len(mid)+len(out)}
  } else {{v:l,cp:0}}
 }
}
fn put_n2(l:list<list<list<num>>>,idx:num,val:list<list<num>>)->PutN2 {
 if idx==len(l) {
  {v:concat(l,[val]),cp:len(l)+1}
 } else {
  if idx<len(l) {
   let left=slice(l,0,idx)
   let right=slice(l,idx+1,len(l))
   let mid=concat([val],right)
   let out=concat(left,mid)
   {v:out,cp:len(left)+len(right)+len(mid)+len(out)}
  } else {{v:l,cp:0}}
 }
}
fn put_root(l:list<list<list<list<num>>>>,idx:num,val:list<list<list<num>>>)->PutR {
 if idx==len(l) {
  {v:concat(l,[val]),cp:len(l)+1}
 } else {
  if idx<len(l) {
   let left=slice(l,0,idx)
   let right=slice(l,idx+1,len(l))
   let mid=concat([val],right)
   let out=concat(left,mid)
   {v:out,cp:len(left)+len(right)+len(mid)+len(out)}
  } else {{v:l,cp:0}}
 }
}
fn v_put(v:Vec,idx:num,val:num)->PutVec {
 if idx<0 || idx>v.size {
  {v:v,cp:0}
 } else {
  let a=floor(idx/32768)
  let b=floor(idx/1024)%32
  let c=floor(idx/32)%32
  let d=idx%32
  let n2=if a<len(v.root) {at(v.root,a)} else {no_n2()}
  let n1=if b<len(n2) {at(n2,b)} else {no_n1()}
  let lf=if c<len(n1) {at(n1,c)} else {no_nums()}
  let pl=put_leaf(lf,d,val)
  let p1=put_n1(n1,c,pl.v)
  let p2=put_n2(n2,b,p1.v)
  let pr=put_root(v.root,a,p2.v)
  {v:{size:if idx>=v.size {v.size+1} else {v.size},root:pr.v},cp:pl.cp+p1.cp+p2.cp+pr.cp}
 }
}
fn v_get(v:Vec,idx:num)->num {
 if idx<0 || idx>=v.size {
  -1
 } else {
  let a=floor(idx/32768)
  let b=floor(idx/1024)%32
  let c=floor(idx/32)%32
  let d=idx%32
  let n2=at(v.root,a)
  let n1=at(n2,b)
  let lf=at(n1,c)
  at(lf,d)
 }
}
type VFlat={items:list<num>,cp:num}
fn v_flatten(v:Vec)->VFlat {
 if v.size==0 {
  {items:no_nums(),cp:0}
 } else {
  let f1=flatten(v.root)
  let f2=flatten(f1)
  let f3=flatten(f2)
  let items=slice(f3,0,v.size)
  {items:items,cp:len(f1)+len(f2)+len(f3)+len(items)}
 }
}
type VPSt={ops:list<num>,v:Vec,i:num,next:num,cp:num}
type VPStep={done:bool,value:VPSt}
type VPM={v:Vec,vals:list<num>,j:num,cp:num}
type VPMStep={done:bool,value:VPM}
fn v_push_rev_step(m:VPM)->VPMStep {
 if m.j<0 {{done:true,value:m}} else {
  let r=v_put(m.v,m.v.size,at(m.vals,m.j))
  {done:false,value:{..m,v:r.v,j:m.j-1,cp:m.cp+r.cp}}
 }
}
fn v_pending_step(s:VPSt)->VPStep {
 if s.i>=len(s.ops) {{done:true,value:s}} else {
  let n=at(s.ops,s.i)
  let base=s.v
  let v1=if base.size>0 {{..base,size:base.size-1}} else {base}
  if n==0 {
   {done:false,value:{..s,i:s.i+1,v:v1}}
  } else {
   let vals=push_vals(s.next,n)
   let pm=run_steps(n+1,{v:v1,vals:vals,j:n-1,cp:s.cp},v_push_rev_step).value
   {done:false,value:{..s,i:s.i+1,v:pm.v,next:s.next+n,cp:pm.cp}}
  }
 }
}
fn v_pending_replay(ops:list<num>,detail:bool)->Summary {
 let initv=v_put(v_empty(),0,1)
 let r=run_steps(len(ops)+1,{ops:ops,v:initv.v,i:0,next:2,cp:initv.cp},v_pending_step)
 let fl=v_flatten(r.value.v)
 let items=reverse(fl.items)
 let top=if len(items)>0 {at(items,0)} else {-1}
 mk_summary(true,"",r.value.v.size,top,r.value.cp+fl.cp+len(items),sum_list(items),if detail {items} else {no_nums()})
}
fn v_pending(ops:list<num>,detail:bool)->Summary {
 let dom=validate_pending(ops)
 if !dom.ok {
  mk_summary(false,dom.why,0,-1,0,0,no_nums())
 } else {
  v_pending_replay(ops,detail)
 }
}
type VFSt={ops:list<num>,v:Vec,i:num,cp:num}
type VFStep={done:bool,value:VFSt}
fn v_index_step(s:VFSt)->VFStep {
 if s.i>=len(s.ops) {{done:true,value:s}} else {
  let d=at(s.ops,s.i)
  let id=s.i*100000
  if d==0 {
   let r=v_put(v_empty(),0,id)
   {done:false,value:{..s,i:s.i+1,v:r.v,cp:s.cp+r.cp}}
  } else {
   if d>s.v.size {
    {done:true,value:s}
   } else {
    let vb=s.v
    let v0=if vb.size>d {{..vb,size:d}} else {vb}
    let pv=v_get(v0,d-1)
    let r1=v_put(v0,d-1,pv+1)
    let r2=v_put(r1.v,r1.v.size,id)
    {done:false,value:{..s,i:s.i+1,v:r2.v,cp:s.cp+r1.cp+r2.cp}}
   }
  }
 }
}
fn v_index_replay(ops:list<num>,detail:bool)->Summary {
 let r=run_steps(len(ops)+1,{ops:ops,v:v_empty(),i:0,cp:0},v_index_step)
 let fl=v_flatten(r.value.v)
 let top=if len(fl.items)>0 {floor(at(fl.items,len(fl.items)-1)/100000)} else {-1}
 mk_summary(true,"",len(fl.items),top,r.value.cp+fl.cp,sum_list(fl.items),fl.items)
}
fn v_index(ops:list<num>,detail:bool)->Summary {
 let dom=validate_index(ops)
 if !dom.ok {
  mk_summary(false,dom.why,0,-1,0,0,no_nums())
 } else {
  v_index_replay(ops,detail)
 }
}
type VASt={n:num,i:num,v:Vec,cp:num}
type VAStep={done:bool,value:VASt}
fn v_append_step(s:VASt)->VAStep {
 if s.i>=s.n {{done:true,value:s}} else {
  let r=v_put(s.v,s.v.size,s.i)
  {done:false,value:{..s,i:s.i+1,v:r.v,cp:s.cp+r.cp}}
 }
}
fn v_append(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 let r=run_steps(n+1,{n:n,i:0,v:v_empty(),cp:0},v_append_step)
 let fl=v_flatten(r.value.v)
 let top=if len(fl.items)>0 {at(fl.items,len(fl.items)-1)} else {-1}
 mk_summary(true,"",len(fl.items),top,r.value.cp+fl.cp,sum_list(fl.items),if detail {fl.items} else {no_nums()})
}
type VSQ={n:num,i:num,v:Vec,cp:num}
type VSQStep={done:bool,value:VSQ}
fn v_seq_step(q:VSQ)->VSQStep {
 if q.i>=q.n {{done:true,value:q}} else {
  let r=v_put(q.v,q.v.size,q.i)
  {done:false,value:{..q,i:q.i+1,v:r.v,cp:q.cp+r.cp}}
 }
}
fn v_seq(n:num)->VSQ {
 run_steps(n+1,{n:n,i:0,v:v_empty(),cp:0},v_seq_step).value
}
type VBS={n:num,updates:num,k:num,old:Vec,cur:Vec,sum:num,cp:num}
type VBStep={done:bool,value:VBS}
fn v_branch_step(s:VBS)->VBStep {
 if s.k>=s.updates {{done:true,value:s}} else {
  let idx=floor((s.k+1)*s.n/(s.updates+1))
  let nv=1000000+s.k
  let r=v_put(s.cur,idx,nv)
  {done:false,value:{..s,k:s.k+1,cur:r.v,sum:s.sum+nv-idx,cp:s.cp+r.cp}}
 }
}
fn v_branch_replay(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 let u=at_or(ops,1,0)
 let b=v_seq(n)
 let bs=n*(n-1)/2
 let r=run_steps(u+1,{n:n,updates:u,k:0,old:b.v,cur:b.v,sum:bs,cp:b.cp},v_branch_step)
 let oi=if detail {v_flatten(r.value.old).items} else {no_nums()}
 let ni=if detail {v_flatten(r.value.cur).items} else {no_nums()}
 mk_branch(true,"",n,r.value.cp,bs,r.value.sum,oi,ni)
}
fn v_branch(ops:list<num>,detail:bool)->Summary {
 let dom=validate_branch(ops)
 if !dom.ok {
  mk_branch(false,dom.why,0,0,0,0,no_nums(),no_nums())
 } else {
  v_branch_replay(ops,detail)
 }
}
fn v_bounds(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 let idx=at_or(ops,1,0)
 let b=v_seq(n)
 let val=v_get(b.v,idx)
 let items=if detail {v_flatten(b.v).items} else {no_nums()}
 mk_summary(true,"",n,val,b.cp,val,items)
}

// ---- append-only collect_steps builder ----
type BSt={i:num,n:num}
type BStep={done:bool,value:BSt,emit:list<num>}
fn builder_step(s:BSt)->BStep {
 if s.i>=s.n {{done:true,value:s,emit:[]}} else {{done:false,value:{..s,i:s.i+1},emit:[s.i]}}
}
fn builder_append(ops:list<num>,detail:bool)->Summary {
 let n=at_or(ops,0,0)
 let items=collect_steps(n+1,{i:0,n:n},builder_step).items
 let top=if len(items)>0 {at(items,len(items)-1)} else {-1}
 mk_summary(true,"",len(items),top,n,sum_list(items),if detail {items} else {no_nums()})
}

on coll_existing(ev:{mode:text,ops:list<num>,detail:bool})->{state:Summary,actions:list<action>} {
 let s=if ev.mode=="pending" {ex_pending(ev.ops,ev.detail)} else {
  if ev.mode=="index" {ex_index(ev.ops,ev.detail)} else {
   if ev.mode=="append" {ex_append(ev.ops,ev.detail)} else {
    if ev.mode=="branch" {ex_branch(ev.ops,ev.detail)} else {
     if ev.mode=="bounds" {ex_bounds(ev.ops,ev.detail)} else {mk_summary(false,"UNKNOWN_MODE",0,-1,0,0,no_nums())}
    }
   }
  }
 }
 {state:s,actions:[]}
}
on coll_tail(ev:{mode:text,ops:list<num>,detail:bool})->{state:Summary,actions:list<action>} {
 let s=if ev.mode=="pending" {ts_pending(ev.ops,ev.detail)} else {
  if ev.mode=="index" {ts_index(ev.ops,ev.detail)} else {
   if ev.mode=="append" {ts_append(ev.ops,ev.detail)} else {
    if ev.mode=="branch" {ts_branch(ev.ops,ev.detail)} else {
     if ev.mode=="bounds" {ts_bounds(ev.ops,ev.detail)} else {mk_summary(false,"UNKNOWN_MODE",0,-1,0,0,no_nums())}
    }
   }
  }
 }
 {state:s,actions:[]}
}
on coll_flat(ev:{mode:text,ops:list<num>,detail:bool})->{state:Summary,actions:list<action>} {
 let s=if ev.mode=="pending" {fl_pending(ev.ops,ev.detail)} else {
  if ev.mode=="index" {fl_index(ev.ops,ev.detail)} else {
   if ev.mode=="append" {fl_append(ev.ops,ev.detail)} else {
    if ev.mode=="branch" {fl_branch(ev.ops,ev.detail)} else {
     if ev.mode=="bounds" {fl_bounds(ev.ops,ev.detail)} else {mk_summary(false,"UNKNOWN_MODE",0,-1,0,0,no_nums())}
    }
   }
  }
 }
 {state:s,actions:[]}
}
on coll_vector(ev:{mode:text,ops:list<num>,detail:bool})->{state:Summary,actions:list<action>} {
 let s=if ev.mode=="pending" {v_pending(ev.ops,ev.detail)} else {
  if ev.mode=="index" {v_index(ev.ops,ev.detail)} else {
   if ev.mode=="append" {v_append(ev.ops,ev.detail)} else {
    if ev.mode=="branch" {v_branch(ev.ops,ev.detail)} else {
     if ev.mode=="bounds" {v_bounds(ev.ops,ev.detail)} else {mk_summary(false,"UNKNOWN_MODE",0,-1,0,0,no_nums())}
    }
   }
  }
 }
 {state:s,actions:[]}
}
on coll_builder(ev:{mode:text,ops:list<num>,detail:bool})->{state:Summary,actions:list<action>} {
 let s=if ev.mode=="append" {builder_append(ev.ops,ev.detail)} else {mk_summary(false,"UNKNOWN_MODE",0,-1,0,0,no_nums())}
 {state:s,actions:[]}
}
on coll_existing_bench(ev:{mode:text,ops:list<num>,detail:bool})->{state:Summary,actions:list<action>} {
 let s=if ev.mode=="pending" {ex_pending_replay(ev.ops,ev.detail)} else {
  if ev.mode=="index" {ex_index_replay(ev.ops,ev.detail)} else {
   if ev.mode=="branch" {ex_branch_replay(ev.ops,ev.detail)} else {mk_summary(false,"UNKNOWN_MODE",0,-1,0,0,no_nums())}
  }
 }
 {state:s,actions:[]}
}
on coll_tail_bench(ev:{mode:text,ops:list<num>,detail:bool})->{state:Summary,actions:list<action>} {
 let s=if ev.mode=="pending" {ts_pending_replay(ev.ops,ev.detail)} else {
  if ev.mode=="index" {ts_index_replay(ev.ops,ev.detail)} else {
   if ev.mode=="branch" {ts_branch_replay(ev.ops,ev.detail)} else {mk_summary(false,"UNKNOWN_MODE",0,-1,0,0,no_nums())}
  }
 }
 {state:s,actions:[]}
}
on coll_flat_bench(ev:{mode:text,ops:list<num>,detail:bool})->{state:Summary,actions:list<action>} {
 let s=if ev.mode=="pending" {fl_pending_replay(ev.ops,ev.detail)} else {
  if ev.mode=="index" {fl_index_replay(ev.ops,ev.detail)} else {
   if ev.mode=="branch" {fl_branch_replay(ev.ops,ev.detail)} else {mk_summary(false,"UNKNOWN_MODE",0,-1,0,0,no_nums())}
  }
 }
 {state:s,actions:[]}
}
on coll_vector_bench(ev:{mode:text,ops:list<num>,detail:bool})->{state:Summary,actions:list<action>} {
 let s=if ev.mode=="pending" {v_pending_replay(ev.ops,ev.detail)} else {
  if ev.mode=="index" {v_index_replay(ev.ops,ev.detail)} else {
   if ev.mode=="branch" {v_branch_replay(ev.ops,ev.detail)} else {mk_summary(false,"UNKNOWN_MODE",0,-1,0,0,no_nums())}
  }
 }
 {state:s,actions:[]}
}
`;

export const collectionProgram = checkPure(collectionProgramSource, {
  libraries: [STD_TEXT],
  limits: baseLimits,
});
if (collectionProgram.status !== "valid") {
  throw Error("Collection programme failed compile: " + JSON.stringify(collectionProgram.diagnostics.slice(0, 5)));
}

export function validatePendingOps(ops) {
  if (!Array.isArray(ops)) return { ok: false, reason: "PENDING_TRACE_NOT_LIST", index: -1 };
  let depth = 1;
  for (let i = 0; i < ops.length; i++) {
    const n = ops[i];
    if (!Number.isInteger(n) || n < 0 || n > 7) return { ok: false, reason: "PENDING_PUSH_OUT_OF_RANGE", index: i };
    depth -= 1;
    if (depth < 0) return { ok: false, reason: "PENDING_UNDERFLOW", index: i };
    depth += n;
  }
  return { ok: true, reason: "", index: -1 };
}

export function validateIndexDepths(ops) {
  if (!Array.isArray(ops)) return { ok: false, reason: "INDEX_TRACE_NOT_LIST", index: -1 };
  let size = 0;
  for (let i = 0; i < ops.length; i++) {
    const d = ops[i];
    if (!Number.isInteger(d) || d < 0 || d > size) return { ok: false, reason: "INDEX_DEPTH_OUT_OF_RANGE", index: i };
    size = d === 0 ? 1 : d + 1;
  }
  return { ok: true, reason: "", index: -1 };
}

export function validateBranchOps(ops) {
  if (!Array.isArray(ops)) return { ok: false, reason: "BRANCH_TRACE_NOT_LIST", index: -1 };
  const n = ops[0] ?? 0;
  const u = ops[1] ?? 0;
  if (!Number.isInteger(n) || n < 0) return { ok: false, reason: "BRANCH_SIZE_INVALID", index: 0 };
  if (!Number.isInteger(u) || u < 0 || u > n) return { ok: false, reason: "BRANCH_UPDATES_OUT_OF_RANGE", index: 1 };
  return { ok: true, reason: "", index: -1 };
}

export function handlerForStrategy(strategy, mode) {
  const bench = mode === "pending" || mode === "index" || mode === "branch";
  if (strategy === "existing") return bench ? "coll_existing_bench" : "coll_existing";
  if (strategy === "tail-stack") return bench ? "coll_tail_bench" : "coll_tail";
  if (strategy === "small-flat") return bench ? "coll_flat_bench" : "coll_flat";
  if (strategy === "vector32") return bench ? "coll_vector_bench" : "coll_vector";
  if (strategy === "builder") return "coll_builder";
  throw Error("Unknown collection strategy: " + strategy);
}
