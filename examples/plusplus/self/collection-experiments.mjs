// Offline PI-SIMON-008D collection benchmark driver and report builder.
// No shared runtime, accepted parser/resolver, reader-limit or permission changes.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { fileURLToPath } from "node:url";
import { plan } from "../../../dist/src/runtime.js";
import { DEFAULT_LIMITS } from "../../../dist/src/core/types.js";
import {
  COLLECTION_FORMAT,
  COLLECTION_STRATEGIES,
  APPEND_STRATEGIES,
  FLAT_CAPACITY,
  TAIL_CHUNK,
  VECTOR_BRANCH,
  collectionProgram,
  collectionLimits,
  handlerForStrategy,
  validateBranchOps,
  validateIndexDepths,
  validatePendingOps,
} from "./collection-program.mjs";
import { buildFixtureTraces, traceFormat } from "./collection-traces.mjs";
import { profileFixtureFormat } from "./profile-fixtures.mjs";

export const collectionReportFormat = COLLECTION_FORMAT;
export const defaultRuns = 3;
export const defaultWarmups = 1;
export const selfRuns = 2;
export const selfWarmups = 0;

const childFile = fileURLToPath(new URL("collection-child.mjs", import.meta.url));
const round = (n) => (n === null || n === undefined ? null : Number(n.toFixed(3)));

export function updatesForSize(n) {
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(1, Math.min(256, Math.floor(n / 32) || 1, n));
}

export function runInProcess(strategy, mode, ops, detail = false) {
  const start = performance.now();
  let p;
  try {
    p = plan(collectionProgram, handlerForStrategy(strategy), { mode, ops, detail }, null, collectionLimits);
  } catch (error) {
    return {
      ok: false,
      exception: error instanceof Error ? error.message : String(error),
      refusal: { code: "INTERNAL_ERROR", category: "internal", message: error instanceof Error ? error.message : String(error) },
      state: null,
      metrics: null,
      ms: performance.now() - start,
    };
  }
  const ms = performance.now() - start;
  if (!p.ok) {
    const err = p.error ?? {};
    return {
      ok: false,
      exception: null,
      refusal: {
        code: typeof err.code === "string" && err.code ? err.code : "PLAN_REFUSED",
        category: "budget",
        message: typeof err.message === "string" && err.message ? err.message : String(err.code ?? "PLAN_REFUSED"),
      },
      state: null,
      metrics: p.metrics ?? null,
      ms,
    };
  }
  return {
    ok: true,
    exception: null,
    refusal: p.state && p.state.ok === false ? { code: p.state.reason, category: "collection", message: p.state.reason } : null,
    state: p.state,
    metrics: p.metrics,
    ms,
  };
}

export function runChildCase({ strategy, mode, ops, detail = false, warmups, runs }) {
  const payload = JSON.stringify({ strategy, mode, ops, detail, warmups, runs });
  const child = spawnSync(process.execPath, [childFile], {
    input: payload,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (child.error) throw Error("Measurement child failed for " + strategy + "/" + mode + ": " + child.error.message);
  if (child.status !== 0) {
    throw Error("Measurement child exited " + child.status + " for " + strategy + "/" + mode + ": " + (child.stderr || child.stdout));
  }
  try {
    return JSON.parse(child.stdout);
  } catch (error) {
    throw Error("Measurement child produced invalid JSON for " + strategy + "/" + mode + ": " + child.stdout.slice(0, 400));
  }
}

function makeRow(fixtureId, workload, strategy, ops, childResult, extra = {}) {
  const state = childResult.state;
  const refusal = childResult.refusal ?? null;
  const ok = Boolean(childResult.ok && state && state.ok !== false && !refusal);
  const copiedElements = state ? state.copied : null;
  const row = {
    fixture: fixtureId,
    workload,
    strategy,
    ok,
    reason: refusal ? refusal.code : (state ? state.reason : ""),
    refusal,
    size: state ? state.size : null,
    top: state ? state.top : null,
    copiedElements,
    copiedBytesEstimate: copiedElements === null ? null : copiedElements * 8,
    checksum: state ? state.checksum : null,
    oldSum: state ? state.oldSum : null,
    newSum: state ? state.newSum : null,
    coldMs: childResult.coldMs,
    warmSamplesMs: childResult.warmSamplesMs,
    warmMedianMs: childResult.warmMedianMs,
    warmMinMs: childResult.warmMinMs,
    warmMaxMs: childResult.warmMaxMs,
    fuelUsed: childResult.metrics ? childResult.metrics.fuelUsed : null,
    allocationsUsed: childResult.metrics ? childResult.metrics.allocationsUsed : null,
    maxCallDepthReached: childResult.metrics ? childResult.metrics.maxCallDepthReached : null,
    warmups: extra.warmups,
    measuredRuns: extra.runs,
  };
  if (workload === "append" && strategy === "existing") {
    const n = Array.isArray(ops) ? ops[0] : 0;
    row.naiveCopiesFormulaEstimate = n * (n + 1) / 2;
  }
  if (!childResult.ok) {
    row.failedEvaluation = true;
    row.exception = childResult.exception ?? null;
  }
  return row;
}

function measureCase(trace, workload, strategy, options) {
  const fixtureId = trace.fixture.id;
  const isSelf = fixtureId === "self";
  const warmups = options.warmups ?? (isSelf ? selfWarmups : defaultWarmups);
  const runs = options.runs ?? (isSelf ? selfRuns : defaultRuns);
  let ops;
  if (workload === "pending") ops = trace.pending.ops;
  else if (workload === "index") ops = trace.index.depths;
  else if (workload === "append") ops = [trace.fixture.nodes];
  else if (workload === "branch") ops = [trace.fixture.nodes, updatesForSize(trace.fixture.nodes)];
  else throw Error("Unknown workload: " + workload);
  if (workload === "pending") {
    const domain = validatePendingOps(ops);
    if (!domain.ok) throw Error("Pending trace violates supported domain before benchmark (" + fixtureId + "): " + domain.reason + " at step " + domain.index);
  } else if (workload === "index") {
    const domain = validateIndexDepths(ops);
    if (!domain.ok) throw Error("Index trace violates supported domain before benchmark (" + fixtureId + "): " + domain.reason + " at step " + domain.index);
  } else if (workload === "branch") {
    const domain = validateBranchOps(ops);
    if (!domain.ok) throw Error("Branch trace violates supported domain before benchmark (" + fixtureId + "): " + domain.reason + " at step " + domain.index);
  }
  const handlerStrategy = workload === "append" && strategy === "tail-stack-reverse" ? "tail-stack" : strategy;
  const result = runChildCase({ strategy: handlerStrategy, mode: workload, ops, detail: false, warmups, runs });
  return makeRow(fixtureId, workload, strategy, ops, result, { warmups, runs });
}

function rowFor(rows, fixture, workload, strategy) {
  return rows.find((r) => r.fixture === fixture && r.workload === workload && r.strategy === strategy) ?? null;
}

function compactRow(row) {
  if (!row) return null;
  return {
    fixture: row.fixture,
    strategy: row.strategy,
    ok: row.ok,
    reason: row.reason,
    size: row.size,
    copiedElements: row.copiedElements,
    copiedBytesEstimate: row.copiedBytesEstimate,
    fuelUsed: row.fuelUsed,
    allocationsUsed: row.allocationsUsed,
    coldMs: row.coldMs,
    warmMedianMs: row.warmMedianMs,
  };
}

function buildHighlights(rows) {
  const compare = (fixture, workload, a, b) => {
    const ra = rowFor(rows, fixture, workload, a);
    const rb = rowFor(rows, fixture, workload, b);
    if (!ra || !rb) return null;
    return {
      fixture,
      workload,
      baseline: compactRow(ra),
      candidate: compactRow(rb),
      copiedRatio: ra.copiedElements && rb.copiedElements ? Number((rb.copiedElements / ra.copiedElements).toFixed(4)) : null,
      fuelRatio: ra.fuelUsed && rb.fuelUsed ? Number((rb.fuelUsed / ra.fuelUsed).toFixed(4)) : null,
      warmRatio: ra.warmMedianMs && rb.warmMedianMs ? Number((rb.warmMedianMs / ra.warmMedianMs).toFixed(4)) : null,
    };
  };
  const equalToken = {};
  for (const workload of ["pending", "index", "append", "branch"]) {
    const strategyList = workload === "append" ? APPEND_STRATEGIES : COLLECTION_STRATEGIES;
    const shallow = strategyList.map((s) => compactRow(rowFor(rows, "equal-token-shallow", workload, s)));
    const deep = strategyList.map((s) => compactRow(rowFor(rows, "equal-token-deep", workload, s)));
    const ratios = {};
    for (const strategy of strategyList) {
      const a = rowFor(rows, "equal-token-shallow", workload, strategy);
      const b = rowFor(rows, "equal-token-deep", workload, strategy);
      ratios[strategy] = {
        copiedDeepOverShallow: a?.copiedElements && b?.copiedElements ? Number((b.copiedElements / a.copiedElements).toFixed(4)) : null,
        fuelDeepOverShallow: a?.fuelUsed && b?.fuelUsed ? Number((b.fuelUsed / a.fuelUsed).toFixed(4)) : null,
        warmDeepOverShallow: a?.warmMedianMs && b?.warmMedianMs ? Number((b.warmMedianMs / a.warmMedianMs).toFixed(4)) : null,
      };
    }
    equalToken[workload] = { shallow, deep, ratios };
  }
  return {
    pendingSelfExistingVsTail: compare("self", "pending", "existing", "tail-stack"),
    pendingSelfExistingVsVector: compare("self", "pending", "existing", "vector32"),
    pendingDeepExistingVsTail: compare("equal-token-deep", "pending", "existing", "tail-stack"),
    indexSelfExistingVsTail: compare("self", "index", "existing", "tail-stack"),
    indexDeepExistingVsTail: compare("equal-token-deep", "index", "existing", "tail-stack"),
    indexSelfExistingVsVector: compare("self", "index", "existing", "vector32"),
    appendSelfBuilderVsTailReverse: compare("self", "append", "builder", "tail-stack-reverse"),
    appendRepeat32BuilderVsExisting: compare("repeat-32", "append", "existing", "builder"),
    branchSelfExistingVsTail: compare("self", "branch", "existing", "tail-stack"),
    branchSelfExistingVsVector: compare("self", "branch", "existing", "vector32"),
    branchRepeat32ExistingVsVector: compare("repeat-32", "branch", "existing", "vector32"),
    equalToken,
  };
}

function tinyListProbes() {
  const sizes = [0, 1, 2, 4, 8, 16, 32, 64];
  const strategies = ["existing", "tail-stack", "small-flat", "vector32"];
  const rows = [];
  for (const strategy of strategies) {
    for (const size of sizes) {
      const app = runInProcess(strategy, "append", [size], false);
      rows.push({
        kind: "append",
        strategy,
        sizeInput: size,
        ok: Boolean(app.ok && app.state?.ok !== false && !app.refusal),
        reason: app.refusal?.code ?? "",
        size: app.state?.size ?? null,
        copiedElements: app.state?.copied ?? null,
        copiedBytesEstimate: app.state ? app.state.copied * 8 : null,
        fuelUsed: app.metrics?.fuelUsed ?? null,
        allocationsUsed: app.metrics?.allocationsUsed ?? null,
        singleCallMs: round(app.ms),
      });
      const branch = runInProcess(strategy, "branch", [size, updatesForSize(size)], false);
      rows.push({
        kind: "branch",
        strategy,
        sizeInput: size,
        updates: updatesForSize(size),
        ok: Boolean(branch.ok && branch.state?.ok !== false && !branch.refusal),
        reason: branch.refusal?.code ?? "",
        size: branch.state?.size ?? null,
        copiedElements: branch.state?.copied ?? null,
        copiedBytesEstimate: branch.state ? branch.state.copied * 8 : null,
        fuelUsed: branch.metrics?.fuelUsed ?? null,
        allocationsUsed: branch.metrics?.allocationsUsed ?? null,
        singleCallMs: round(branch.ms),
      });
    }
  }
  return rows;
}

function emptyAndBoundsProbes() {
  const strategies = ["existing", "tail-stack", "small-flat", "vector32"];
  const empty = [];
  const bounds = [];
  for (const strategy of strategies) {
    const idx = runInProcess(strategy, "index", [], false);
    empty.push({
      kind: "index",
      strategy,
      ok: Boolean(idx.ok && idx.state?.ok !== false && !idx.refusal),
      size: idx.state?.size ?? null,
      top: idx.state?.top ?? null,
      items: idx.state?.items ?? null,
      copiedElements: idx.state?.copied ?? null,
      fuelUsed: idx.metrics?.fuelUsed ?? null,
      allocationsUsed: idx.metrics?.allocationsUsed ?? null,
    });
    const app = runInProcess(strategy, "append", [0], false);
    empty.push({
      kind: "append",
      strategy,
      ok: Boolean(app.ok && app.state?.ok !== false && !app.refusal),
      size: app.state?.size ?? null,
      top: app.state?.top ?? null,
      copiedElements: app.state?.copied ?? null,
      fuelUsed: app.metrics?.fuelUsed ?? null,
      allocationsUsed: app.metrics?.allocationsUsed ?? null,
    });
    const br = runInProcess(strategy, "branch", [0, 0], false);
    empty.push({
      kind: "branch",
      strategy,
      ok: Boolean(br.ok && br.state?.ok !== false && !br.refusal),
      size: br.state?.size ?? null,
      oldSum: br.state?.oldSum ?? null,
      newSum: br.state?.newSum ?? null,
      copiedElements: br.state?.copied ?? null,
      fuelUsed: br.metrics?.fuelUsed ?? null,
      allocationsUsed: br.metrics?.allocationsUsed ?? null,
    });
    for (const index of [-1, 0, 4, 5]) {
      const b = runInProcess(strategy, "bounds", [5, index], false);
      bounds.push({
        strategy,
        n: 5,
        index,
        ok: Boolean(b.ok && b.state?.ok !== false && !b.refusal),
        value: b.state?.top ?? null,
        size: b.state?.size ?? null,
        copiedElements: b.state?.copied ?? null,
        fuelUsed: b.metrics?.fuelUsed ?? null,
        allocationsUsed: b.metrics?.allocationsUsed ?? null,
      });
    }
  }
  return { empty, bounds };
}

function buildAdversarial(rows) {
  const flatIndexSelf = rowFor(rows, "self", "index", "small-flat");
  const flatPendingDeep = rowFor(rows, "equal-token-deep", "pending", "small-flat");
  const naiveSelf = rowFor(rows, "self", "append", "existing");
  const vectorSelfPending = rowFor(rows, "self", "pending", "vector32");
  const existingSelfPending = rowFor(rows, "self", "pending", "existing");
  const tailSelfPending = rowFor(rows, "self", "pending", "tail-stack");
  return {
    smallFlatCapacity: {
      capacity: FLAT_CAPACITY,
      indexSelfRefusal: flatIndexSelf ? { ok: flatIndexSelf.ok, reason: flatIndexSelf.reason, fuelUsed: flatIndexSelf.fuelUsed, copiedElements: flatIndexSelf.copiedElements } : null,
      pendingDeepRefusal: flatPendingDeep ? { ok: flatPendingDeep.ok, reason: flatPendingDeep.reason, fuelUsed: flatPendingDeep.fuelUsed, copiedElements: flatPendingDeep.copiedElements } : null,
    },
    naiveAppendSelf: naiveSelf ? {
      ok: naiveSelf.ok,
      reason: naiveSelf.reason,
      fuelUsed: naiveSelf.fuelUsed,
      allocationsUsed: naiveSelf.allocationsUsed,
      copiedElementsMeasured: naiveSelf.copiedElements,
      naiveCopiesFormulaEstimate: naiveSelf.naiveCopiesFormulaEstimate,
      estimateNote: "The formula n*(n+1)/2 is exact for the naive concat loop; the self run exhausted local fuel before completing, so its copied count is an estimate, not a measurement.",
    } : null,
    vectorPendingSelfOverhead: vectorSelfPending && existingSelfPending ? {
      vectorCopiedElements: vectorSelfPending.copiedElements,
      existingCopiedElements: existingSelfPending.copiedElements,
      tailCopiedElements: tailSelfPending ? tailSelfPending.copiedElements : null,
      vectorFuelUsed: vectorSelfPending.fuelUsed,
      existingFuelUsed: existingSelfPending.fuelUsed,
      note: "Vector pending replays push-many as reversed appends to a top-at-end representation; it copies path nodes on every append and is not warranted for deep LIFO pending stacks.",
    } : null,
  };
}

export function buildCollectionReport(options = {}) {
  const traceStart = performance.now();
  const traces = options.traces ?? buildFixtureTraces();
  const tracePreparationMs = round(performance.now() - traceStart);
  const fixtureIds = options.fixtureIds ? new Set(options.fixtureIds) : null;
  const selected = fixtureIds ? traces.fixtures.filter((f) => fixtureIds.has(f.fixture.id)) : traces.fixtures;
  const rows = [];
  for (const trace of selected) {
    for (const strategy of COLLECTION_STRATEGIES) {
      rows.push(measureCase(trace, "pending", strategy, options));
      rows.push(measureCase(trace, "index", strategy, options));
      rows.push(measureCase(trace, "branch", strategy, options));
    }
    for (const strategy of APPEND_STRATEGIES) {
      rows.push(measureCase(trace, "append", strategy, options));
    }
  }
  const probes = {
    tinyLists: tinyListProbes(),
    ...emptyAndBoundsProbes(),
  };
  const report = {
    format: collectionReportFormat,
    acceptedBase: "81dd07f1224a0e0b49ba5debc19ad5cc316742db",
    traceFormat,
    fixtureFormat: profileFixtureFormat,
    tracePreparationMs,
    environment: {
      node: process.version,
      v8: process.versions.v8,
      platform: process.platform,
      arch: process.arch,
      cpuModel: cpus()[0]?.model ?? "unknown",
      logicalCpus: cpus().length,
      totalMemoryBytes: totalmem(),
    },
    limits: {
      localProfile: collectionLimits,
      defaults: { ...DEFAULT_LIMITS },
      offlineOverride: "maxActionPayloadBytes=12000000 only for the offline benchmark driver's fixture-derived trace event; DEFAULT_LIMITS, reader and live limits are unchanged.",
    },
    parameters: {
      flatCapacity: FLAT_CAPACITY,
      tailChunk: TAIL_CHUNK,
      vectorBranch: VECTOR_BRANCH,
      defaultRuns,
      defaultWarmups,
      selfRuns,
      selfWarmups,
      branchUpdates: "max(1, min(256, floor(nodes/32) or 1, nodes)); 0 for n=0",
      pendingTraceDomain: "integer push counts 0..7; initial depth 1; each step pops one; underflow or out-of-range refuses before replay",
      indexTraceDomain: "integer depths starting at 0; each depth must be <= current stack size (increase by at most one, decrease freely); invalid refuses INDEX_DEPTH_OUT_OF_RANGE",
      branchDomain: "integer size n >= 0 and integer updates u with 0 <= u <= n; invalid size refuses BRANCH_SIZE_INVALID, invalid updates refuses BRANCH_UPDATES_OUT_OF_RANGE",
    },
    methods: {
      cold: "First plan() call in a fresh Node child process after module import/program compile; no prior handler execution.",
      warm: "Median of measured plan() calls in the same child after warmup calls; raw samples retained. Self uses 0 warmups and 2 measured runs; other fixtures use 1 warmup and 3 measured runs.",
      copies: "copiedElements is a source-level count of list slots copied or constructed by explicit prototype operations (slice, concat, reverse, flatten, vector path nodes, tail chunk/spine slots, and output materialization where applicable). It is not V8 allocator instrumentation.",
      copiedBytes: "copiedBytesEstimate = copiedElements * 8 (assumed 8-byte reference slot); this is an estimate, not measured heap bytes.",
      fuelAllocations: "Fuel and allocations are measured by plan() metrics for the SIMON prototype evaluation, including prototype state-record updates and final summary export.",
      traces: "Pending traces are per-step push counts derived from an isolated instrumented copy of accepted parse.simon; index traces are accepted index node depths from parseSource(). Trace preparation is outside measured timings.",
      pendingDomain: "All four public pending handlers validate the trace domain (0..7 integer pushes, no underflow) before replay; invalid traces return ok:false with PENDING_PUSH_OUT_OF_RANGE or PENDING_UNDERFLOW. The benchmark driver validates fixture pending traces before measurement and the child uses prevalidated bench replay handlers, so prevalidation is excluded from timed replay.",
      indexDomain: "All four public index handlers validate depth sequences before replay; invalid depths return ok:false with INDEX_DEPTH_OUT_OF_RANGE. The benchmark driver validates fixture index traces before measurement and the child uses prevalidated bench replay handlers, so prevalidation is excluded from timed replay.",
      branchDomain: "All four public branch handlers require integer size n >= 0 and integer updates 0 <= u <= n; invalid size returns BRANCH_SIZE_INVALID and invalid updates BRANCH_UPDATES_OUT_OF_RANGE. Valid updates use distinct indices and sum tracking; the benchmark driver validates branch traces before measurement and the child uses prevalidated bench replay handlers.",
      branchEstimate: "Branch rows include base construction and updates; no separate update-only timer is claimed.",
    },
    fixtureTraces: selected.map((t) => ({
      fixture: t.fixture,
      pending: t.pending.metadata,
      index: t.index.metadata,
    })),
    results: rows,
    highlights: buildHighlights(rows),
    probes,
    adversarial: buildAdversarial(rows),
    limitations: [
      "Offline experiments only; accepted parse.simon, resolver.simon, engine.mjs, runtime/src, reader budgets, host permissions and TypeScript reference are unchanged.",
      "The benchmark driver locally overrides maxActionPayloadBytes to 12,000,000 to pass fixture-derived trace arrays; DEFAULT_LIMITS and reader/live limits are unchanged.",
      "Pending traces are push-count traces from an instrumented parser copy, not full rule-name strings; numeric rule IDs preserve stack depth/order operations.",
      "Index frames are encoded as id*100000+next numeric values to isolate collection cost; real compiler frames carry more fields.",
      "copiedElements is source-level list-slot instrumentation; copiedBytesEstimate assumes 8-byte slots and excludes object/array headers and GC effects. It is an estimate, not allocator measurement.",
      "Builder append counts n output materialization slots; collect_steps internal host-array pushes are not counted as explicit copies but are charged by measured fuel/allocations.",
      "Self naive append exhausts the local 150M fuel budget; its copied count is reported as a formula estimate, not a measurement.",
      "Cold timing is the first plan() call in a fresh child after program compile; it includes event snapshot and output validation overhead. Warm timing is median after warmup; self uses two measured warm samples.",
      "Peak memory is not measured in this packet; copied bytes and fuel/allocations are reported instead.",
      "No adoption or shared runtime change is proposed by this packet; results are evidence for a separately reviewed change if warranted.",
    ],
  };
  return report;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export { median };

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf("--output");
  const fixtureIndex = args.indexOf("--fixtures");
  const options = {};
  if (fixtureIndex >= 0 && args[fixtureIndex + 1]) {
    options.fixtureIds = args[fixtureIndex + 1].split(",").map((s) => s.trim()).filter(Boolean);
  }
  const report = buildCollectionReport(options);
  const json = JSON.stringify(report, null, 2) + "\n";
  if (outIndex >= 0 && args[outIndex + 1]) writeFileSync(args[outIndex + 1], json);
  else process.stdout.write(json);
}
