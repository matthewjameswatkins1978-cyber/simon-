// PI-SIMON-008A offline compiler-stage profiler.
// Measures the accepted 008 scanner, parser, index, full output and resolver
// without modifying parse.simon, resolver.simon, engine.mjs or host limits.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpus, arch, platform, release, totalmem } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import { checkPure, plan } from "../../../dist/src/runtime.js";
import { STD_TEXT } from "../../../dist/src/stdlib/text.js";
import {
  limits,
  parseSource,
  resolveSource,
  source as parseSourceText,
  resolverSource as resolverSourceText,
} from "./engine.mjs";
import {
  acceptedBase,
  profileCases,
  profileFixtureFormat,
  profileFormat,
} from "./profile-fixtures.mjs";
import {
  parseStageSkin,
  resolveStageSkin,
  stageDefinitions,
} from "./profile-stage-handlers.mjs";
import {
  buildInstrumentedProgramSource,
  instrumentationCaveats,
  instrumentationFormat,
} from "./profile-instrumentation.mjs";

export { acceptedBase, profileFormat };

const selfFile = (name) => fileURLToPath(new URL(name, import.meta.url));

const PEAK_MEMORY_METHOD =
  "Fresh Node child process per case/stage; includes process startup, engine bootstrap compile, stage program compile and one executed stage run; peak is process.resourceUsage().maxRSS (KiB) at child exit, not a timed warm sample.";
const SAMPLING_METHOD =
  "performance.now() wall-clock around synchronous plan() calls (full output and evaluation estimate) and separate JSON.stringify + Buffer.from(...,'utf8') encoding loops; raw samples are retained and medians use sorted midpoint.";
const EVALUATION_METHOD =
  "The same full-output handler is run with local plan override maxStateBytes:1, so state export refuses STATE_TOO_LARGE immediately after handler evaluation; evaluationMedianMs includes input snapshot and refusal/error overhead, while boundaryConversionEstimateMs is max(0, fullMedianMs - evaluationMedianMs).";
const ENCODING_METHOD =
  "Separate paired loops outside plan(): JSON.stringify(state) for JSON text, then Buffer.from(jsonText,'utf8') for UTF-8 bytes; encoding.totalMedianMs is the sum of both medians.";

const programSources = {
  parseProfile: () => parseSourceText + "\n" + parseStageSkin,
  resolveProfile: () => parseSourceText + "\n" + resolverSourceText + "\n" + resolveStageSkin,
  instrumented: () => buildInstrumentedProgramSource(parseSourceText, resolverSourceText),
};
const compiled = new Map();

function programFor(kind) {
  if (!programSources[kind]) throw Error("Unknown profiler program: " + kind);
  if (!compiled.has(kind)) {
    const source = programSources[kind]();
    const checked = checkPure(source, { libraries: [STD_TEXT], limits });
    if (checked.status !== "valid") {
      throw Error("Profiler program compile failed for " + kind + ": " + JSON.stringify(checked.diagnostics.slice(0, 3)));
    }
    compiled.set(kind, { program: checked, bytes: Buffer.byteLength(source, "utf8") });
  }
  return compiled.get(kind).program;
}

function requirePlan(program, handler, text) {
  const p = plan(program, handler, { source: text }, null, limits);
  if (!p.ok) throw Error("Plan failed for " + handler + ": " + JSON.stringify(p.error));
  if (p.actions.length) throw Error("Unexpected actions from " + handler);
  return p;
}

function requireEvaluationPlan(program, handler, text) {
  const p = plan(program, handler, { source: text }, null, { ...limits, maxStateBytes: 1 });
  if (p.ok || p.error?.code !== "STATE_TOO_LARGE") {
    throw Error("Evaluation probe failed for " + handler + ": " + JSON.stringify(p.error));
  }
  return p;
}

function round(value) {
  return Number(value.toFixed(3));
}

function summary(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    runs: samples.length,
    samplesMs: samples.map(round),
    medianMs: round(median),
    minMs: round(sorted[0]),
    maxMs: round(sorted[sorted.length - 1]),
  };
}

function timed(fn) {
  const start = performance.now();
  const value = fn();
  return { ms: performance.now() - start, value };
}

function projectResolution(b) {
  return {
    scopes: (b.scopes ?? []).map((x) => ({ id: x.id, parent: x.pa, kind: x.ki, owner: x.ow, start: x.s, end: x.e, startToken: x.ts, endToken: x.te })),
    declarations: (b.decls ?? []).map((x) => ({ id: x.id, name: x.nm, kind: x.ki, scope: x.sc, node: x.no, exported: x.ex, duplicate: x.du, start: x.s, end: x.e, startToken: x.ts, endToken: x.te, nameStart: x.ns, nameEnd: x.ne })),
    references: (b.refs ?? []).map((x) => ({ id: x.id, name: x.nm, role: x.ro, category: x.ca, scope: x.sc, target: x.ta, start: x.s, end: x.e, startToken: x.ts, endToken: x.te, reason: x.rs })),
    errors: (b.errs ?? []).map((x) => ({ id: x.id, code: x.cd, name: x.nm, message: x.ms, start: x.s, end: x.e, startToken: x.ts, endToken: x.te })),
    totals: {
      references: b.to.refs, resolved: b.to.res, deferred: b.to.def, error: b.to.err,
      builtin: b.to.bi, constructor: b.to.co, typeRefs: b.to.ty, fieldLabels: b.to.fl,
      namedArgLabels: b.to.na,
    },
    valid: Boolean(b.va),
  };
}

function stateShape(state) {
  const keys = Object.keys(state).sort();
  const has = (key) => Object.prototype.hasOwnProperty.call(state, key);
  return {
    keys,
    tokens: Array.isArray(state.tokens) ? state.tokens.length - 1 : null,
    events: has("events") && Array.isArray(state.events) ? state.events.length : null,
    hasEvents: has("events"),
    nodes: state.index && typeof state.index.nodeCount === "number" ? state.index.nodeCount : null,
    resolution: Array.isArray(state.refs)
      ? { valid: Boolean(state.va), references: state.refs.length, errors: Array.isArray(state.errs) ? state.errs.length : null }
      : null,
  };
}

function measureNoop(programKind, text, runs, warmups) {
  const program = programFor(programKind);
  for (let i = 0; i < warmups; i++) requirePlan(program, "profile_noop", text);
  const samples = [];
  for (let i = 0; i < runs; i++) samples.push(timed(() => requirePlan(program, "profile_noop", text)).ms);
  return summary(samples);
}

function measureStage(caseItem, definition, options) {
  const program = programFor(definition.program);
  const text = caseItem.source;

  for (let i = 0; i < options.warmups; i++) requirePlan(program, definition.handler, text);
  const fullSamples = [];
  let fullPlan = null;
  for (let i = 0; i < options.runs; i++) {
    const t = timed(() => requirePlan(program, definition.handler, text));
    fullSamples.push(t.ms);
    fullPlan = t.value;
  }
  const fullSummary = summary(fullSamples);

  for (let i = 0; i < options.warmups; i++) requireEvaluationPlan(program, definition.handler, text);
  const evalSamples = [];
  let evalPlan = null;
  for (let i = 0; i < options.evalRuns; i++) {
    const t = timed(() => requireEvaluationPlan(program, definition.handler, text));
    evalSamples.push(t.ms);
    evalPlan = t.value;
  }
  const evalSummary = summary(evalSamples);

  const state = fullPlan.state;
  const jsonWarm = JSON.stringify(state);
  for (let i = 0; i < options.warmups; i++) {
    const js = JSON.stringify(state);
    Buffer.from(js, "utf8");
  }
  const jsonSamples = [];
  const utf8Samples = [];
  let jsonText = jsonWarm;
  for (let i = 0; i < options.encodingRuns; i++) {
    const j = timed(() => JSON.stringify(state));
    jsonSamples.push(j.ms);
    jsonText = j.value;
    utf8Samples.push(timed(() => Buffer.from(jsonText, "utf8")).ms);
  }
  const jsonSummary = summary(jsonSamples);
  const utf8Summary = summary(utf8Samples);
  const outputBytes = Buffer.from(jsonText, "utf8").length;

  const evaluationFuel = evalPlan.metrics?.fuelUsed ?? 0;
  const evaluationAllocations = evalPlan.metrics?.allocationsUsed ?? 0;
  const evaluationMedianMs = evalSummary.medianMs;
  const boundaryConversionEstimateMs = round(Math.max(0, fullSummary.medianMs - evaluationMedianMs));

  const row = {
    stage: definition.id,
    program: definition.program,
    handler: definition.handler,
    includes: definition.includes,
    outputShape: definition.outputShape,
    warmups: options.warmups,
    runs: options.runs,
    samplesMs: fullSummary.samplesMs,
    medianMs: fullSummary.medianMs,
    minMs: fullSummary.minMs,
    maxMs: fullSummary.maxMs,
    fuel: fullPlan.metrics.fuelUsed,
    allocations: fullPlan.metrics.allocationsUsed,
    maxCallDepthReached: fullPlan.metrics.maxCallDepthReached,
    evaluationRuns: options.evalRuns,
    evaluationSamplesMs: evalSummary.samplesMs,
    evaluationMedianMs,
    evaluationMinMs: evalSummary.minMs,
    evaluationMaxMs: evalSummary.maxMs,
    evaluationFuel,
    evaluationAllocations,
    evaluationMaxCallDepthReached: evalPlan.metrics?.maxCallDepthReached ?? null,
    boundaryConversionEstimateMs,
    boundaryConversionFuelEstimate: Math.max(0, fullPlan.metrics.fuelUsed - evaluationFuel),
    encoding: {
      method: ENCODING_METHOD,
      jsonStringifyRuns: options.encodingRuns,
      jsonStringifySamplesMs: jsonSummary.samplesMs,
      jsonStringifyMedianMs: jsonSummary.medianMs,
      utf8EncodeRuns: options.encodingRuns,
      utf8EncodeSamplesMs: utf8Summary.samplesMs,
      utf8EncodeMedianMs: utf8Summary.medianMs,
      totalMedianMs: round(jsonSummary.medianMs + utf8Summary.medianMs),
      outputBytes,
      jsonChars: jsonText.length,
    },
    outputBytes,
    shape: stateShape(state),
    peakMemoryKiB: null,
    verification: {},
  };
  return { row, state, fullPlan, evaluationPlan: evalPlan };
}

function runMemoryProbe(caseId, stageId) {
  const fixture = profileCases().find((item) => item.id === caseId);
  const definition = stageDefinitions.find((item) => item.id === stageId);
  if (!fixture) throw Error("Unknown memory-probe case: " + caseId);
  if (!definition) throw Error("Unknown memory-probe stage: " + stageId);
  const p = requirePlan(programFor(definition.program), definition.handler, fixture.source);
  return {
    caseId,
    stage: stageId,
    maxRSSKiB: process.resourceUsage().maxRSS,
    heapUsedBytes: process.memoryUsage().heapUsed,
    fuel: p.metrics.fuelUsed,
    allocations: p.metrics.allocationsUsed,
  };
}

function measurePeakMemory(caseId, stageId) {
  const child = spawnSync(
    process.execPath,
    [selfFile("profile.mjs"), "--memory-probe", caseId, stageId],
    { encoding: "utf8", timeout: 600000 },
  );
  if (child.error) throw child.error;
  if (child.status !== 0) {
    throw Error("Memory probe failed for " + caseId + "/" + stageId + ": " + (child.stderr || child.stdout));
  }
  const line = String(child.stdout).trim().split(/\r?\n/).filter(Boolean).pop();
  const parsed = JSON.parse(line);
  return parsed;
}

function verifyFullAgainstAccepted(caseItem, row, state, acceptedParse) {
  assert.deepStrictEqual(state.tokens, acceptedParse.tokens, caseItem.id + " full tokens vs accepted driver");
  assert.deepStrictEqual(state.events, acceptedParse.events, caseItem.id + " full events vs accepted driver");
  assert.deepStrictEqual(state.index, acceptedParse.index, caseItem.id + " full index vs accepted driver");
  assert.equal(state.ok, acceptedParse.ok, caseItem.id + " full ok vs accepted driver");
  assert.equal(state.problem, acceptedParse.problem, caseItem.id + " full problem vs accepted driver");
  assert.equal(state.offset, acceptedParse.offset, caseItem.id + " full offset vs accepted driver");
  assert.deepStrictEqual(state.diagnostic, acceptedParse.diagnostic, caseItem.id + " full diagnostic vs accepted driver");
  assert.equal(row.fuel, acceptedParse.metrics.fuelUsed, caseItem.id + " full fuel vs accepted driver");
  assert.equal(row.allocations, acceptedParse.metrics.allocationsUsed, caseItem.id + " full allocations vs accepted driver");
  row.verification = {
    acceptedDriverMatch: true,
    tokensMatchFull: true,
    eventsMatchFull: true,
    indexMatchFull: true,
    parseDecisionMatchFull: true,
    diagnosticMatchFull: true,
    fuelMatchAccepted: true,
    allocationsMatchAccepted: true,
  };
}

function verifySharedStage(caseItem, row, definition, state, fullState) {
  if (!fullState) {
    row.verification = { skipped: "full stage not selected for comparison" };
    return;
  }
  if (definition.id === "scan") {
    assert.deepStrictEqual(state.tokens, fullState.tokens, caseItem.id + " scan tokens vs full");
    row.verification = { tokensMatchFull: true };
    return;
  }
  if (definition.id === "parse") {
    assert.deepStrictEqual(state.tokens, fullState.tokens, caseItem.id + " parse tokens vs full");
    assert.deepStrictEqual(state.events, fullState.events, caseItem.id + " parse events vs full");
    assert.equal(state.ok, fullState.ok, caseItem.id + " parse ok vs full");
    assert.equal(state.problem, fullState.problem, caseItem.id + " parse problem vs full");
    assert.equal(state.offset, fullState.offset, caseItem.id + " parse offset vs full");
    row.verification = {
      tokensMatchFull: true,
      eventsMatchFull: true,
      parseDecisionMatchFull: true,
    };
    return;
  }
  if (definition.id === "index-no-events") {
    assert.deepStrictEqual(state.tokens, fullState.tokens, caseItem.id + " index tokens vs full");
    assert.deepStrictEqual(state.index, fullState.index, caseItem.id + " index vs full");
    assert.equal(state.ok, fullState.ok, caseItem.id + " index ok vs full");
    assert.equal(state.problem, fullState.problem, caseItem.id + " index problem vs full");
    assert.equal(state.offset, fullState.offset, caseItem.id + " index offset vs full");
    assert.equal(Object.prototype.hasOwnProperty.call(state, "events"), false, caseItem.id + " index events omitted");
    assert.equal(Object.prototype.hasOwnProperty.call(fullState, "events"), true, caseItem.id + " full events present");
    row.verification = {
      tokensMatchFull: true,
      indexMatchFull: true,
      parseDecisionMatchFull: true,
      eventsOmitted: true,
    };
    return;
  }
  if (definition.id === "resolve") {
    const projected = projectResolution(state);
    const accepted = resolveSource(caseItem.source);
    const expected = accepted.resolution;
    assert.deepStrictEqual(projected.scopes, expected.scopes, caseItem.id + " resolve scopes vs accepted");
    assert.deepStrictEqual(projected.declarations, expected.declarations, caseItem.id + " resolve declarations vs accepted");
    assert.deepStrictEqual(projected.references, expected.references, caseItem.id + " resolve references vs accepted");
    assert.deepStrictEqual(projected.errors, expected.errors, caseItem.id + " resolve errors vs accepted");
    assert.deepStrictEqual(projected.totals, expected.totals, caseItem.id + " resolve totals vs accepted");
    assert.equal(projected.valid, expected.valid, caseItem.id + " resolve valid vs accepted");
    assert.equal(row.fuel, expected.metrics.fuelUsed, caseItem.id + " resolve fuel vs accepted");
    assert.equal(row.allocations, expected.metrics.allocationsUsed, caseItem.id + " resolve allocations vs accepted");
    row.verification = {
      acceptedDriverMatch: true,
      fuelMatchAccepted: true,
      allocationsMatchAccepted: true,
      resolutionValid: projected.valid,
      resolutionReferences: projected.references.length,
      resolutionErrors: projected.errors.length,
    };
    return;
  }
  throw Error("Unhandled stage verification: " + definition.id);
}

function countOutputs(caseItem, neededStages, fullState, resolutionMeta) {
  const program = programFor("instrumented");
  const run = (handler) => requirePlan(program, handler, caseItem.source).state;
  let scan = null;
  let parse = null;
  let index = null;
  let resolveCounts = null;
  if (neededStages.has("scan")) scan = run("profile_count_scan");
  if (neededStages.has("parse")) parse = run("profile_count_parse");
  if (neededStages.has("index-no-events") || neededStages.has("full")) index = run("profile_count_index");
  if (neededStages.has("resolve")) resolveCounts = run("profile_count_resolve");
  const checks = [];
  const check = (label, ok, detail) => {
    checks.push({ check: label, ok: Boolean(ok), detail: detail ?? "" });
    if (!ok) throw Error("Instrumentation verification failed for " + caseItem.id + " " + label + ": " + (detail ?? ""));
  };
  if (fullState) {
    if (scan) {
      check("scan tokens", scan.tokens === fullState.tokens.length, scan.tokens + " vs " + fullState.tokens.length);
      check("scan copies zero", scan.pc === 0 && scan.pe === 0 && scan.rc === 0 && scan.re === 0 && scan.bc === 0 && scan.be === 0);
    }
    if (parse) {
      check("parse tokens", parse.tokens === fullState.tokens.length, parse.tokens + " vs " + fullState.tokens.length);
      check("parse events", parse.events === fullState.events.length, parse.events + " vs " + fullState.events.length);
      check("parse index copies zero", parse.rc === 0 && parse.re === 0 && parse.bc === 0 && parse.be === 0);
    }
    if (index) {
      check("index tokens", index.tokens === fullState.tokens.length);
      check("index events", index.events === fullState.events.length);
      check("index nodes", index.nodes === fullState.index.nodeCount);
      check("index ok", index.ok === fullState.ok);
    }
    if (resolveCounts) {
      check("resolve tokens", resolveCounts.tokens === fullState.tokens.length);
      check("resolve events", resolveCounts.events === fullState.events.length);
      check("resolve nodes", resolveCounts.nodes === fullState.index.nodeCount);
      if (resolutionMeta) {
        check("resolve references", resolveCounts.refs === resolutionMeta.references);
        check("resolve errors", resolveCounts.errors === resolutionMeta.errors);
        check("resolve valid", resolveCounts.valid === resolutionMeta.valid);
      }
    }
  }
  const copies = (c) => ({
    pendingListOps: c.pc,
    pendingListElements: c.pe,
    indexReverseStackOps: c.rc,
    indexReverseStackElements: c.re,
    indexBuildStackOps: c.bc,
    indexBuildStackElements: c.be,
  });
  return {
    byStage: {
      scan: scan ? copies(scan) : null,
      parse: parse ? copies(parse) : null,
      "index-no-events": index ? copies(index) : null,
      full: index ? copies(index) : null,
      resolve: resolveCounts ? copies(resolveCounts) : null,
    },
    resolution: resolveCounts
      ? { references: resolveCounts.refs, errors: resolveCounts.errors, valid: resolveCounts.valid }
      : null,
    verification: { ok: checks.length ? checks.every((item) => item.ok) : null, checks },
  };
}

function runCase(caseItem, selectedStages, options) {
  const selected = stageDefinitions.filter((item) => selectedStages.has(item.id));
  const fullDefinition = selected.find((item) => item.id === "full") ?? null;
  const rows = new Map();
  const noopCache = new Map();
  let fullState = null;
  let resolutionMeta = null;

  const noopFor = (programKind) => {
    if (!noopCache.has(programKind)) {
      noopCache.set(programKind, measureNoop(programKind, caseItem.source, Math.max(1, options.noopRuns ?? options.runs), options.warmups));
    }
    return noopCache.get(programKind);
  };

  const runStage = (definition) => {
    const measured = measureStage(caseItem, definition, options);
    const noop = noopFor(definition.program);
    measured.row.noopMedianMs = noop.medianMs;
    measured.row.noopSamplesMs = noop.samplesMs;
    measured.row.evaluationWorkEstimateMs = round(Math.max(0, measured.row.evaluationMedianMs - noop.medianMs));
    measured.row.peakMemoryMethod = PEAK_MEMORY_METHOD;
    if (options.measureMemory) {
      const probe = measurePeakMemory(caseItem.id, definition.id);
      measured.row.peakMemoryKiB = probe.maxRSSKiB;
    }
    return measured;
  };

  if (fullDefinition) {
    const measured = runStage(fullDefinition);
    fullState = measured.state;
    rows.set("full", measured.row);
    if (options.verifyBaselines) {
      const accepted = parseSource(caseItem.source);
      verifyFullAgainstAccepted(caseItem, measured.row, fullState, accepted);
    }
  } else if (options.verifyBaselines) {
    // Keep a comparison baseline outside the timed stages.
    fullState = parseSource(caseItem.source);
  }

  for (const definition of selected) {
    if (definition.id === "full") continue;
    const measured = runStage(definition);
    if (definition.id === "resolve") {
      resolutionMeta = {
        valid: Boolean(measured.state.va),
        references: measured.state.refs?.length ?? 0,
        errors: measured.state.errs?.length ?? 0,
      };
    }
    if (definition.id === "resolve" && !options.verifyBaselines) {
      measured.row.verification = { skipped: "accepted driver checks disabled" };
    } else {
      verifySharedStage(caseItem, measured.row, definition, measured.state, fullState);
    }
    rows.set(definition.id, measured.row);
  }

  const fullMeta = fullState
    ? {
        tokens: fullState.tokens.length - 1,
        tokensWithEof: fullState.tokens.length,
        events: fullState.events.length,
        nodes: fullState.index.nodeCount,
      }
    : null;

  let instrumentation = null;
  if (options.measureCounts) {
    instrumentation = countOutputs(caseItem, selectedStages, fullState, resolutionMeta);
    for (const definition of selected) {
      const row = rows.get(definition.id);
      row.stackCopies = instrumentation.byStage[definition.id] ?? null;
    }
  }

  const measurements = selected.map((definition) => rows.get(definition.id)).filter(Boolean);
  const { source: _source, ...fixtureMeta } = caseItem;
  return {
    ...fixtureMeta,
    tokens: fullMeta?.tokens ?? null,
    events: fullMeta?.events ?? null,
    nodes: fullMeta?.nodes ?? null,
    measurements,
    instrumentation: instrumentation
      ? {
          method: "isolated in-memory profiler copy; counters excluded from timed runs",
          verification: instrumentation.verification,
          resolution: instrumentation.resolution,
        }
      : null,
    verification: {
      full: rows.get("full")?.verification ?? null,
      stages: Object.fromEntries(scoreStages(measurements).map((row) => [row.stage, row.verification])),
    },
  };
}

function scoreStages(measurements) {
  return stageDefinitions.map((definition) => measurements.find((row) => row.stage === definition.id)).filter(Boolean);
}

function buildEqualTokenCheck(cases) {
  const shallow = cases.find((item) => item.id === "equal-token-shallow");
  const deep = cases.find((item) => item.id === "equal-token-deep");
  if (!shallow || !deep || shallow.tokens == null || deep.tokens == null) return null;
  const row = (item, stage) => item.measurements.find((m) => m.stage === stage);
  const shallowFull = row(shallow, "full");
  const deepFull = row(deep, "full");
  const shallowResolve = row(shallow, "resolve");
  const deepResolve = row(deep, "resolve");
  assert.equal(shallow.tokens, deep.tokens, "equal-token pair token count");
  assert.ok(deep.events > shallow.events, "deep fixture has more events than shallow at equal tokens");
  assert.ok(deep.nodes > shallow.nodes, "deep fixture has more index nodes than shallow at equal tokens");
  return {
    pair: "equal-token-135",
    shallow: {
      id: shallow.id,
      bytes: shallow.bytes,
      tokens: shallow.tokens,
      events: shallow.events,
      nodes: shallow.nodes,
      fullMedianMs: shallowFull?.medianMs ?? null,
      fullEvaluationWorkEstimateMs: shallowFull?.evaluationWorkEstimateMs ?? null,
      resolveMedianMs: shallowResolve?.medianMs ?? null,
      pendingListElements: shallowFull?.stackCopies?.pendingListElements ?? null,
      indexStackElements: shallowFull?.stackCopies
        ? shallowFull.stackCopies.indexReverseStackElements + shallowFull.stackCopies.indexBuildStackElements
        : null,
    },
    deep: {
      id: deep.id,
      bytes: deep.bytes,
      tokens: deep.tokens,
      events: deep.events,
      nodes: deep.nodes,
      fullMedianMs: deepFull?.medianMs ?? null,
      fullEvaluationWorkEstimateMs: deepFull?.evaluationWorkEstimateMs ?? null,
      resolveMedianMs: deepResolve?.medianMs ?? null,
      pendingListElements: deepFull?.stackCopies?.pendingListElements ?? null,
      indexStackElements: deepFull?.stackCopies
        ? deepFull.stackCopies.indexReverseStackElements + deepFull.stackCopies.indexBuildStackElements
        : null,
    },
    equalTokens: shallow.tokens === deep.tokens,
    tokenDelta: deep.tokens - shallow.tokens,
    eventRatio: round(deep.events / Math.max(1, shallow.events)),
    nodeRatio: round(deep.nodes / Math.max(1, shallow.nodes)),
  };
}

function buildAnalysis(cases) {
  const self = cases.find((item) => item.id === "self");
  const selfRows = self ? self.measurements : [];
  const rowByStage = Object.fromEntries(selfRows.map((row) => [row.stage, row]));
  const stageRankingSelf = selfRows
    .map((row) => ({
      stage: row.stage,
      medianMs: row.medianMs,
      evaluationMedianMs: row.evaluationMedianMs,
      evaluationWorkEstimateMs: row.evaluationWorkEstimateMs,
      boundaryConversionEstimateMs: row.boundaryConversionEstimateMs,
      encodingMedianMs: row.encoding.totalMedianMs,
      fuel: row.fuel,
      allocations: row.allocations,
      outputBytes: row.outputBytes,
    }))
    .sort((a, b) => b.evaluationWorkEstimateMs - a.evaluationWorkEstimateMs);

  const components = [];
  for (const row of selfRows) {
    components.push({
      id: `self:${row.stage}:evaluation`,
      caseId: "self",
      stage: row.stage,
      component: "evaluation-work-estimate",
      medianMs: row.evaluationWorkEstimateMs,
    });
    components.push({
      id: `self:${row.stage}:boundary-conversion`,
      caseId: "self",
      stage: row.stage,
      component: "boundary-conversion-estimate",
      medianMs: row.boundaryConversionEstimateMs,
    });
    components.push({
      id: `self:${row.stage}:encoding`,
      caseId: "self",
      stage: row.stage,
      component: "encoding",
      medianMs: row.encoding.totalMedianMs,
    });
  }
  const componentRankingSelf = components.sort((a, b) => b.medianMs - a.medianMs);

  let resolutionIncrement = null;
  if (rowByStage.resolve && rowByStage["index-no-events"]) {
    const resolveEval = rowByStage.resolve.evaluationMedianMs;
    const indexEval = rowByStage["index-no-events"].evaluationMedianMs;
    resolutionIncrement = {
      selfResolveMedianMs: rowByStage.resolve.medianMs,
      selfResolveEvaluationMedianMs: resolveEval,
      selfIndexNoEventsEvaluationMedianMs: indexEval,
      buildresIncrementEstimateMs: round(Math.max(0, resolveEval - indexEval)),
      note: "Estimate compares same-fixture resolve handler evaluation (tokenize+parse+index+buildres) with index-no-events handler evaluation (tokenize+parse+index); buildres alone is not separately instrumented.",
    };
  }

  return {
    stageRankingSelf,
    componentRankingSelf,
    resolutionIncrement,
    equalTokenCheck: buildEqualTokenCheck(cases),
  };
}

export function runProfile(options = {}) {
  const opts = {
    runs: 5,
    warmups: 1,
    evalRuns: 5,
    encodingRuns: 5,
    noopRuns: 5,
    measureMemory: true,
    measureCounts: true,
    verifyBaselines: true,
    cases: null,
    stages: null,
    ...options,
  };
  if (!Number.isSafeInteger(opts.noopRuns) || opts.noopRuns < 1) throw Error("noopRuns must be a positive integer");
  if (!Number.isSafeInteger(opts.runs) || opts.runs < 1) throw Error("runs must be a positive integer");
  if (!Number.isSafeInteger(opts.warmups) || opts.warmups < 1) throw Error("warmups must be a positive integer");
  if (!Number.isSafeInteger(opts.evalRuns) || opts.evalRuns < 1) throw Error("evalRuns must be a positive integer");
  if (!Number.isSafeInteger(opts.encodingRuns) || opts.encodingRuns < 1) throw Error("encodingRuns must be a positive integer");

  const allCases = profileCases();
  const requestedCases = opts.cases?.length ? new Set(opts.cases) : null;
  const cases = requestedCases ? allCases.filter((item) => requestedCases.has(item.id)) : allCases;
  for (const id of requestedCases ?? []) {
    if (!allCases.some((item) => item.id === id)) throw Error("Unknown case: " + id);
  }
  const selectedStages = new Set(opts.stages?.length ? opts.stages : stageDefinitions.map((item) => item.id));
  for (const id of selectedStages) {
    if (!stageDefinitions.some((item) => item.id === id)) throw Error("Unknown stage: " + id);
  }

  const caseReports = cases.map((caseItem) => runCase(caseItem, selectedStages, opts));
  const analysis = buildAnalysis(caseReports);
  const cpuList = cpus();
  const stageList = stageDefinitions.filter((item) => selectedStages.has(item.id));
  return {
    format: profileFormat,
    fixtureFormat: profileFixtureFormat,
    acceptedBase,
    node: process.version,
    runtime: {
      node: process.version,
      platform: platform(),
      architecture: arch(),
      osRelease: release(),
      cpuModel: cpuList[0]?.model ?? "unknown",
      cpuCount: cpuList.length,
      totalMemoryBytes: totalmem(),
      v8Version: process.versions.v8,
    },
    config: {
      runsPerCaseStage: opts.runs,
      warmupsPerCaseStage: opts.warmups,
      evaluationRuns: opts.evalRuns,
      encodingRuns: opts.encodingRuns,
      noopRuns: opts.noopRuns,
      measuredMemory: opts.measureMemory,
      measuredStackCounts: opts.measureCounts,
      verifiedAgainstAcceptedDriver: opts.verifyBaselines,
    },
    methods: {
      sampling: SAMPLING_METHOD,
      evaluation: EVALUATION_METHOD,
      encoding: ENCODING_METHOD,
      peakMemory: PEAK_MEMORY_METHOD,
      counters: "Isolated in-memory LF-normalised profiling copy of parse.simon+resolver.simon; counters are not present in timed handlers.",
    },
    limits: { ...limits },
    readerAndPermissionPolicy: {
      readerBudgetsChanged: false,
      readerDefaultsUnchanged: true,
      hostPermissionsChanged: false,
      note: "No changes to src/, engine.mjs limits, reader defaults or capability permissions; profiler runs only offline through plan with existing local limits.",
    },
    stageDefinitions: stageList.map((item) => ({ ...item })),
    cases: caseReports,
    analysis,
    cannotIsolate: [
      "plan() includes event-source snapshot and handler-result validation before timed work; the noop handler baseline records that shared overhead (see noopMedianMs).",
      EVALUATION_METHOD,
      ENCODING_METHOD,
      "Resolution is executed inside one accepted on resolve handler that re-tokenizes, parses and indexes the source; buildres increment is estimated by subtracting index-no-events evaluation, not separately instrumented.",
      "Stage rows are cumulative, not additive: full contains scanner+parser+index; index-no-events contains scanner+parser+index; parse contains scanner+parser; resolve contains tokenize+parse+index+buildres.",
      "Stack counters are source-level operation/element counts on an isolated profiling copy, not host allocator bytes or garbage-collection cost; counter runs are excluded from timings.",
      "Wall-clock medians are sensitive to JIT, GC, machine load and thermal state; raw samples and min/max are retained; no conclusion about native assembly or cache behaviour is made.",
      ...instrumentationCaveats,
    ],
  };
}

function parseCli(argv) {
  const opts = {};
  const flagValue = (name) => {
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === name && i + 1 < argv.length) return argv[i + 1];
      if (argv[i].startsWith(name + "=")) return argv[i].slice(name.length + 1);
    }
    return undefined;
  };
  const num = (name) => {
    const raw = flagValue(name);
    return raw === undefined ? undefined : Number(raw);
  };
  const output = flagValue("--output");
  if (output !== undefined) opts.output = output;
  if (num("--runs") !== undefined) opts.runs = num("--runs");
  if (num("--warmups") !== undefined) opts.warmups = num("--warmups");
  if (num("--eval-runs") !== undefined) opts.evalRuns = num("--eval-runs");
  if (num("--encoding-runs") !== undefined) opts.encodingRuns = num("--encoding-runs");
  if (num("--noop-runs") !== undefined) opts.noopRuns = num("--noop-runs");
  const cases = flagValue("--cases");
  if (cases !== undefined) opts.cases = cases.split(",").map((s) => s.trim()).filter(Boolean);
  const stages = flagValue("--stages");
  if (stages !== undefined) opts.stages = stages.split(",").map((s) => s.trim()).filter(Boolean);
  if (argv.includes("--no-memory")) opts.measureMemory = false;
  if (argv.includes("--no-counts")) opts.measureCounts = false;
  if (argv.includes("--no-verify")) opts.verifyBaselines = false;
  const probeIndex = argv.indexOf("--memory-probe");
  if (probeIndex >= 0) {
    opts.memoryProbe = [argv[probeIndex + 1], argv[probeIndex + 2]];
  }
  return opts;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  try {
    const cli = parseCli(process.argv.slice(2));
    if (cli.memoryProbe) {
      const result = runMemoryProbe(cli.memoryProbe[0], cli.memoryProbe[1]);
      process.stdout.write(JSON.stringify(result) + "\n");
    } else {
      const report = runProfile(cli);
      const json = JSON.stringify(report, null, 2) + "\n";
      if (cli.output) writeFileSync(resolve(cli.output), json);
      else process.stdout.write(json);
    }
  } catch (error) {
    process.stderr.write((error && error.stack) || String(error) + "\n");
    process.exitCode = 1;
  }
}
