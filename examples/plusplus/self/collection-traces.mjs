// Offline PI-SIMON-008D fixture-derived collection workload traces.
// Instrumentation is an in-memory copy of accepted parse.simon; accepted files are unchanged.
import { createHash } from "node:crypto";
import { checkPure, plan } from "../../../dist/src/runtime.js";
import { STD_TEXT } from "../../../dist/src/stdlib/text.js";
import { limits, source as parseSourceText, parseSource } from "./engine.mjs";
import { profileCases, profileFixtureFormat } from "./profile-fixtures.mjs";
import { validateIndexDepths, validatePendingOps } from "./collection-program.mjs";

export const traceFormat = "pi-simon-008d-traces-v1";

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

function replaceOnce(text, oldText, newText, label) {
  const first = text.indexOf(oldText);
  if (first < 0) throw Error("Trace instrumentation anchor missing: " + label);
  if (text.indexOf(oldText, first + 1) >= 0) throw Error("Trace instrumentation anchor duplicated: " + label);
  return text.slice(0, first) + newText + text.slice(first + oldText.length);
}

export function instrumentParserForTrace(parseText) {
  let text = parseText.replace(/\r\n/g, "\n");
  text = replaceOnce(text,
    "type Event={name:text,index:num}",
    "type Event={name:text,index:num,push:num}",
    "Event push field");
  text = replaceOnce(text,
    " let event={name:r,index:p.i}",
    " let event={name:r,index:p.i,push:0}",
    "event push init");
  text = replaceOnce(text,
    "emit:[{name:\"token\",index:p.i}]",
    "emit:[{name:\"token\",index:p.i,push:0}]",
    "token push");
  text = replaceOnce(text,
    "emit:[{name:\"expected \"++r,index:p.i}]",
    "emit:[{name:\"expected \"++r,index:p.i,push:0}]",
    "expected push");
  text = replaceOnce(text,
`   let pending=concat(rhs,concat(["close"],rest))
   {done:false,value:{..p,pending:pending,delims:delims},emit:[event]}`,
`   let pending=concat(rhs,concat(["close"],rest))
   {done:false,value:{..p,pending:pending,delims:delims},emit:[{..event,push:len(rhs)+1}]}`,
    "node expansion push");
  text = replaceOnce(text,
    "   {done:false,value:{..p,pending:concat(rhs,rest),delims:delims},emit:[]}",
    "   {done:false,value:{..p,pending:concat(rhs,rest),delims:delims},emit:[{..event,push:len(rhs)}]}",
    "non-node expansion push");
  return text + `
type TraceState={ops:list<num>,steps:num,ok:bool}
fn trace_push(e:Event)->num {e.push}
on collection_trace(ev:{source:text})->{state:TraceState,actions:list<action>} {
 let ts=tokenize(ev.source)
 let init={tokens:ts,i:0,pending:["Program"],delims:slice(["expr"],0,0)}
 let res=collect_steps(min(64*len(ts)+8,400000),init,step)
 let ok=res.finished && res.value.i==len(ts)
 {state:{ops:map(res.items,trace_push),steps:len(res.items),ok:ok},actions:[]}
}
`;
}

export const instrumentedParserSource = instrumentParserForTrace(parseSourceText);
export const instrumentedParserProgram = checkPure(instrumentedParserSource, {
  libraries: [STD_TEXT],
  limits,
});
if (instrumentedParserProgram.status !== "valid") {
  throw Error("Trace parser failed compile: " + JSON.stringify(instrumentedParserProgram.diagnostics.slice(0, 4)));
}

export function pendingTraceMetadata(ops, parseOk) {
  let depth = 1;
  let maxPending = 1;
  let minPending = 1;
  let sumPush = 0;
  let nonzeroSteps = 0;
  let maxPush = 0;
  for (const n of ops) {
    depth -= 1;
    depth += n;
    if (depth > maxPending) maxPending = depth;
    if (depth < minPending) minPending = depth;
    sumPush += n;
    if (n > 0) nonzeroSteps += 1;
    if (n > maxPush) maxPush = n;
  }
  const domain = validatePendingOps(ops);
  return {
    steps: ops.length,
    maxPending,
    minPending,
    finalPending: depth,
    sumPush,
    nonzeroSteps,
    maxPush,
    parseOk,
    domainValid: domain.ok,
    domainReason: domain.reason,
    sha256: sha256(JSON.stringify(ops)),
  };
}

export function indexTraceMetadata(depths) {
  let maxDepth = -1;
  for (const d of depths) if (d > maxDepth) maxDepth = d;
  const domain = validateIndexDepths(depths);
  return {
    nodes: depths.length,
    maxDepth,
    finalStackSize: depths.length ? depths[depths.length - 1] + 1 : 0,
    domainValid: domain.ok,
    domainReason: domain.reason,
    sha256: sha256(JSON.stringify(depths)),
  };
}

export function buildFixtureTraces() {
  const fixtures = profileCases();
  const result = [];
  for (const fixture of fixtures) {
    const tp = plan(instrumentedParserProgram, "collection_trace", { source: fixture.source }, null, limits);
    if (!tp.ok) {
      throw Error("Pending trace generation refused for " + fixture.id + ": " + JSON.stringify(tp.error));
    }
    const ops = tp.state.ops;
    if (!tp.state.ok) throw Error("Pending trace parser did not accept " + fixture.id);
    const pending = pendingTraceMetadata(ops, Boolean(tp.state.ok));
    if (!pending.domainValid) throw Error("Pending trace violates supported domain for " + fixture.id + ": " + pending.domainReason);
    const parsed = parseSource(fixture.source);
    if (!parsed.ok || !parsed.index?.valid) {
      throw Error("Accepted parser/index failed for fixture " + fixture.id);
    }
    const nodes = parsed.index.nodes;
    const depths = nodes.map((node) => node.depth);
    const index = indexTraceMetadata(depths);
    if (!index.domainValid) throw Error("Index trace violates supported domain for " + fixture.id + ": " + index.domainReason);
    const tokens = parsed.tokens.length - 1;
    const events = parsed.events.length;
    result.push({
      fixture: {
        id: fixture.id,
        kind: fixture.kind,
        description: fixture.description,
        bytes: fixture.bytes,
        sha256: fixture.sha256,
        tokens,
        events,
        nodes: nodes.length,
        maxDepth: index.maxDepth,
        sourceSha256: fixture.sha256,
      },
      pending: { ops, metadata: pending },
      index: { depths, metadata: index },
    });
  }
  return { format: traceFormat, fixtureFormat: profileFixtureFormat, fixtures: result };
}
