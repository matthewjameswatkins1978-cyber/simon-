// Offline PI-SIMON-008C measurement driver: copies, timing, peak memory, retention.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus, arch, platform, release, totalmem } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { limits, parseSource, resolveSource, source as selfSource } from "./engine.mjs";
import { profileCases } from "./profile-fixtures.mjs";
import {
  STAGE_ARTIFACT_FORMAT,
  STAGE_ARTIFACT_SCHEMA,
  STAGE_ARTIFACT_SCHEMA_VERSION,
  createArtifact,
  createArtifactLease,
  deserializeArtifact,
  resolveArtifact,
  runDirectArtifact,
  runDirectCombined,
  runSerializedArtifact,
  serializeArtifact,
  stageLimits,
  stageProgramBytes,
} from "./stage-artifacts.mjs";

export const acceptedBase = "d3b6b7325eb8a19ffa312e4eadf6ac568d814020";
export const stageReportFormat = STAGE_ARTIFACT_FORMAT;
const scriptFile = fileURLToPath(import.meta.url);
const readSelf = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const normalizeLf = (text) => text.replace(/\r\n/g, "\n");

const score = normalizeLf(readSelf("../score.simon"));
const branches = normalizeLf(readSelf("../branches.simon"));
const unicode = "// 🎵 café 😀\nfn note()->text {\n  \"🎵 café \\u12AB\"\n}\n";
const malformed = "fn f()->num {1 + }";
const unbound = "fn f()->num { missing }";
const ambiguous = "type C= | A {x:num} | B {x:num}\nfn f(c:C)->num { match c { A {x} | B {x} => x } }";

export function measurementCases() {
  const profile = profileCases();
  const byId = new Map(profile.map((item) => [item.id, item]));
  return [
    { id: "self", kind: "self", source: byId.get("self").source },
    { id: "score", kind: "example", source: score },
    { id: "branches", kind: "example", source: branches },
    { id: "equal-token-shallow", kind: "fixture", source: byId.get("equal-token-shallow").source },
    { id: "equal-token-deep", kind: "fixture", source: byId.get("equal-token-deep").source },
    { id: "unicode", kind: "fixture", source: unicode },
    { id: "empty", kind: "fixture", source: "" },
    { id: "malformed", kind: "fixture", source: malformed },
    { id: "unbound", kind: "fixture", source: unbound },
    { id: "ambiguous-pattern", kind: "fixture", source: ambiguous },
  ].map((item) => ({
    ...item,
    sourceBytes: Buffer.byteLength(item.source, "utf8"),
    sourceLength: item.source.length,
  }));
}

const MODES = ["direct-combined", "direct-artifact", "serialized"];

function median(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round(value) {
  return Number(value.toFixed(4));
}

function summary(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    runs: samples.length,
    samplesMs: samples.map(round),
    medianMs: round(median(samples)),
    minMs: round(sorted[0]),
    maxMs: round(sorted[sorted.length - 1]),
  };
}

function timed(fn) {
  const start = performance.now();
  const value = fn();
  return { ms: performance.now() - start, value };
}

function runMode(source, mode, options = {}) {
  if (mode === "direct-combined") return runDirectCombined(source, options);
  if (mode === "direct-artifact") return runDirectArtifact(source, options);
  if (mode === "serialized") return runSerializedArtifact(source, options);
  throw Error("Unknown stage mode: " + mode);
}

function jsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function resultArtifact(run) {
  return run.artifact ?? run.lease?.artifact ?? null;
}

function releaseResult(run) {
  if (run && run.lease && typeof run.lease.release === "function") run.lease.release();
}

function measureCaseMode(caseItem, mode, options) {
  const runs = options.runsByCase?.[caseItem.id] ?? options.runs;
  const warmups = options.warmups;
  for (let i = 0; i < warmups; i++) {
    const run = runMode(caseItem.source, mode, { ttlMs: options.ttlMs, includeEvents: false });
    assert.equal(run.ok, true, caseItem.id + "/" + mode + " warmup");
    releaseResult(run);
  }
  const samples = [];
  let last = null;
  for (let i = 0; i < runs; i++) {
    const t = timed(() => runMode(caseItem.source, mode, { ttlMs: options.ttlMs, includeEvents: false }));
    samples.push(t.ms);
    assert.equal(t.value.ok, true, caseItem.id + "/" + mode + " run " + i);
    last = t.value;
    releaseResult(t.value);
  }
  const artifact = resultArtifact(last);
  const artifactBytes = artifact ? jsonBytes(artifact) : 0;
  const resolutionBytes = jsonBytes(last.resolution ?? last.resolution ?? {});
  const row = {
    mode,
    ...summary(samples),
    cumulative: last.cumulative,
    metrics: last.metrics,
    copies: last.copies,
    artifactJsonBytes: artifactBytes,
    serializedBytes: last.serializedBytes ?? 0,
    resolutionJsonBytes: resolutionBytes,
    parseOk: last.parse?.ok ?? null,
    resolutionValid: last.resolution?.valid ?? null,
    resolutionReferences: last.resolution?.references?.length ?? null,
  };
  return row;
}

function memoryProbe(caseId, mode) {
  const item = measurementCases().find((row) => row.id === caseId);
  if (!item) throw Error("Unknown memory case: " + caseId);
  if (!MODES.includes(mode)) throw Error("Unknown mode: " + mode);
  if (typeof global.gc === "function") global.gc();
  const baseline = process.memoryUsage();
  let run = runMode(item.source, mode, { ttlMs: 60000, includeEvents: false });
  assert.equal(run.ok, true, "memory probe run");
  if (typeof global.gc === "function") global.gc();
  const afterRun = process.memoryUsage();
  let artifact = resultArtifact(run);
  const artifactBytes = artifact ? jsonBytes(artifact) : 0;
  const resolutionBytes = jsonBytes(run.resolution ?? {});
  const serializedBytes = run.serializedBytes ?? 0;
  releaseResult(run);
  // Drop local references to measure retention after release/drop.
  run = null;
  artifact = null;
  if (typeof global.gc === "function") global.gc();
  const afterRelease = process.memoryUsage();
  return {
    caseId,
    mode,
    gcAvailable: typeof global.gc === "function",
    baselineHeapUsedBytes: baseline.heapUsed,
    afterRunHeapUsedBytes: afterRun.heapUsed,
    afterReleaseHeapUsedBytes: afterRelease.heapUsed,
    runHeapDeltaBytes: afterRun.heapUsed - baseline.heapUsed,
    afterReleaseHeapDeltaBytes: afterRelease.heapUsed - baseline.heapUsed,
    maxRSSKiB: process.resourceUsage().maxRSS,
    artifactJsonBytes: artifactBytes,
    serializedBytes,
    resolutionJsonBytes: resolutionBytes,
  };
}

function retentionProbe(caseId, mode, runs, releaseLease) {
  const item = measurementCases().find((row) => row.id === caseId);
  if (!item) throw Error("Unknown retention case: " + caseId);
  if (!MODES.includes(mode)) throw Error("Unknown mode: " + mode);
  if (!Number.isSafeInteger(runs) || runs < 1) throw Error("runs must be positive integer");
  const gc = () => { if (typeof global.gc === "function") global.gc(); };
  gc();
  const beforeCreate = process.memoryUsage();
  let lease = null;
  let artifact = null;
  let artifactJsonBytes = 0;
  if (mode !== "direct-combined") {
    let created = createArtifact(item.source, { ttlMs: 600000, includeEvents: false });
    assert.equal(created.ok, true, "retention create artifact");
    artifact = created.artifact;
    lease = created.lease;
    artifactJsonBytes = jsonBytes(artifact);
    created = null;
  }
  gc();
  const baseline = process.memoryUsage();
  const heapSamples = [];
  let lastSerializedBytes = 0;
  for (let i = 0; i < runs; i++) {
    let run = null;
    if (mode === "direct-combined") {
      run = runDirectCombined(item.source, { ttlMs: 600000 });
      assert.equal(run.ok, true, "retention combined run");
    } else if (mode === "direct-artifact") {
      run = resolveArtifact(lease, { ttlMs: 600000 });
      assert.equal(run.ok, true, "retention direct artifact run");
    } else {
      let json = serializeArtifact(artifact, { now: Date.now() });
      lastSerializedBytes = Buffer.byteLength(json, "utf8");
      let restored = deserializeArtifact(json, { now: Date.now() });
      run = resolveArtifact(restored, { now: Date.now() });
      assert.equal(run.ok, true, "retention serialized run");
      restored = null;
      json = null;
    }
    run = null;
    gc();
    heapSamples.push(process.memoryUsage().heapUsed);
  }
  const afterRuns = process.memoryUsage();
  if (releaseLease && lease) {
    lease.release();
    lease = null;
    artifact = null;
  }
  gc();
  const afterRelease = process.memoryUsage();
  return {
    caseId,
    mode,
    runs,
    release: Boolean(releaseLease),
    gcAvailable: typeof global.gc === "function",
    beforeCreateHeapUsedBytes: beforeCreate.heapUsed,
    afterCreateHeapUsedBytes: baseline.heapUsed,
    artifactHeapBytes: baseline.heapUsed - beforeCreate.heapUsed,
    heapSamplesBytes: heapSamples,
    afterRunsHeapUsedBytes: afterRuns.heapUsed,
    afterReleaseHeapUsedBytes: afterRelease.heapUsed,
    retainedAfterRunsBytes: afterRuns.heapUsed - baseline.heapUsed,
    retainedAfterReleaseBytes: afterRelease.heapUsed - baseline.heapUsed,
    releasedVsBeforeCreateBytes: afterRelease.heapUsed - beforeCreate.heapUsed,
    maxRSSKiB: process.resourceUsage().maxRSS,
    artifactJsonBytes,
    serializedBytes: lastSerializedBytes,
  };
}

function runChild(args) {
  const child = spawnSync(process.execPath, ["--expose-gc", scriptFile, ...args], {
    encoding: "utf8",
    timeout: 600000,
  });
  if (child.error) throw child.error;
  if (child.status !== 0) throw Error("Child failed " + args.join(" ") + ": " + (child.stderr || child.stdout));
  const line = String(child.stdout).trim().split(/\r?\n/).filter(Boolean).pop();
  return JSON.parse(line);
}

function eventsOptInMeasurement(caseId) {
  const item = measurementCases().find((row) => row.id === caseId);
  if (!item) throw Error("Unknown events case: " + caseId);
  const without = createArtifact(item.source, { ttlMs: 600000, includeEvents: false });
  const withEvents = createArtifact(item.source, { ttlMs: 600000, includeEvents: true });
  assert.equal(without.ok && withEvents.ok, true, caseId + " events artifacts");
  const row = {
    caseId,
    withoutEvents: {
      eventsIncluded: without.artifact.eventsIncluded,
      eventsCount: without.artifact.events.length,
      artifactJsonBytes: jsonBytes(without.artifact),
      tokens: without.artifact.tokens.length,
      nodes: without.artifact.index.nodes.length,
      revision: without.artifact.revision,
    },
    withEvents: {
      eventsIncluded: withEvents.artifact.eventsIncluded,
      eventsCount: withEvents.artifact.events.length,
      artifactJsonBytes: jsonBytes(withEvents.artifact),
      tokens: withEvents.artifact.tokens.length,
      nodes: withEvents.artifact.index.nodes.length,
      revision: withEvents.artifact.revision,
    },
    artifactBytesDelta: jsonBytes(withEvents.artifact) - jsonBytes(without.artifact),
    eventsMatchAccepted: JSON.stringify(withEvents.artifact.events) === JSON.stringify(parseSource(item.source).events),
  };
  without.lease.release();
  withEvents.lease.release();
  return row;
}

function contractAdversarial() {
  const item = measurementCases().find((row) => row.id === "score");
  const created = createArtifact(item.source, { ttlMs: 1000, now: 1000 });
  const art = created.artifact;
  const wrongRevision = resolveArtifact({ ...art, revision: "sha256:" + "0".repeat(64) }, { now: 1000 });
  const wrongSchema = resolveArtifact({ ...art, schema: STAGE_ARTIFACT_SCHEMA + "-next" }, { now: 1000 });
  const expired = resolveArtifact(art, { now: art.expiresAt });
  created.lease.release();
  const released = resolveArtifact(created.lease, { now: 1000 });
  const syntaxFuel = created.metrics.fuelUsed;
  const exactBudget = createCumulativeBudgetFor(syntaxFuel);
  const exactCreated = createArtifact(item.source, { ttlMs: 600000, budget: exactBudget });
  const second = exactCreated.ok ? resolveArtifact(exactCreated.lease, { now: 1000, budget: exactBudget }) : null;
  if (exactCreated.lease) exactCreated.lease.release();
  return {
    wrongRevision: { ok: wrongRevision.ok, code: wrongRevision.refusal?.code, category: wrongRevision.refusal?.category },
    wrongSchema: { ok: wrongSchema.ok, code: wrongSchema.refusal?.code, category: wrongSchema.refusal?.category },
    expired: { ok: expired.ok, code: expired.refusal?.code, category: expired.refusal?.category },
    released: { ok: released.ok, code: released.refusal?.code, category: released.refusal?.category },
    cumulativeBudget: {
      syntaxFuel,
      note: "Cumulative second-stage budget check is covered in stage-artifacts-check.mjs with a shared budget object.",
      secondStage: second ? { ok: second.ok, code: second.refusal?.code ?? null } : null,
    },
  };
}

function createCumulativeBudgetFor(fuel) {
  // Local helper to keep adversarial metadata simple; actual cumulative budget tests live in the check script.
  return { limits: { ...stageLimits, maxFuel: fuel }, calls: 0, fuelUsed: 0, allocationsUsed: 0, maxCallDepthReached: 0, actionCount: 0 };
}

export function runStageMeasure(options = {}) {
  const opts = {
    runs: 5,
    warmups: 1,
    ttlMs: 600000,
    runsByCase: { self: 2 },
    measureMemory: true,
    measureRetention: true,
    cases: null,
    ...options,
  };
  if (!Number.isSafeInteger(opts.runs) || opts.runs < 1) throw Error("runs must be positive integer");
  if (!Number.isSafeInteger(opts.warmups) || opts.warmups < 1) throw Error("warmups must be positive integer");
  const all = measurementCases();
  const requested = opts.cases?.length ? new Set(opts.cases) : null;
  const cases = requested ? all.filter((item) => requested.has(item.id)) : all;
  for (const id of requested ?? []) if (!all.some((item) => item.id === id)) throw Error("Unknown case: " + id);

  const caseReports = [];
  for (const item of cases) {
    const modes = {};
    for (const mode of MODES) {
      modes[mode] = measureCaseMode(item, mode, opts);
      if (opts.measureMemory) {
        modes[mode].memory = runChild(["--memory-case", item.id, "--mode", mode]);
      }
    }
    caseReports.push({
      id: item.id,
      kind: item.kind,
      sourceBytes: item.sourceBytes,
      sourceLength: item.sourceLength,
      modes,
    });
  }

  let retention = [];
  if (opts.measureRetention) {
    const retentionPlan = [
      { caseId: "score", mode: "direct-combined", runs: 8, release: true },
      { caseId: "score", mode: "direct-artifact", runs: 8, release: true },
      { caseId: "score", mode: "direct-artifact", runs: 8, release: false },
      { caseId: "score", mode: "serialized", runs: 8, release: true },
      { caseId: "score", mode: "serialized", runs: 8, release: false },
      { caseId: "empty", mode: "direct-artifact", runs: 20, release: true },
      { caseId: "empty", mode: "serialized", runs: 20, release: true },
      { caseId: "self", mode: "direct-combined", runs: 2, release: true },
      { caseId: "self", mode: "direct-artifact", runs: 2, release: true },
    ];
    retention = retentionPlan.map((plan) => runChild([
      "--retention-case", plan.caseId,
      "--mode", plan.mode,
      "--runs", String(plan.runs),
      "--release", plan.release ? "true" : "false",
    ]));
  }

  const eventsOptIn = ["score", "branches", "self"].map(eventsOptInMeasurement);
  const aggregate = {
    cases: caseReports.length,
    modes: MODES,
    copies: Object.fromEntries(MODES.map((mode) => [mode, caseReports.reduce((sum, row) => ({
      tokenCopies: sum.tokenCopies + (row.modes[mode].copies.tokenCopies ?? 0),
      nodeCopies: sum.nodeCopies + (row.modes[mode].copies.nodeCopies ?? 0),
      eventCopies: sum.eventCopies + (row.modes[mode].copies.eventCopies ?? 0),
      serializedBytes: sum.serializedBytes + (row.modes[mode].copies.serializedBytes ?? 0),
      planCalls: sum.planCalls + (row.modes[mode].copies.planCalls ?? 0),
      artifactExports: sum.artifactExports + (row.modes[mode].copies.artifactExports ?? 0),
      artifactImports: sum.artifactImports + (row.modes[mode].copies.artifactImports ?? 0),
    }), { tokenCopies: 0, nodeCopies: 0, eventCopies: 0, serializedBytes: 0, planCalls: 0, artifactExports: 0, artifactImports: 0 })])),
    cumulative: Object.fromEntries(MODES.map((mode) => [mode, caseReports.reduce((sum, row) => ({
      fuelUsed: sum.fuelUsed + row.modes[mode].cumulative.fuelUsed,
      allocationsUsed: sum.allocationsUsed + row.modes[mode].cumulative.allocationsUsed,
    }), { fuelUsed: 0, allocationsUsed: 0 })])),
  };

  const cpuList = cpus();
  return {
    format: stageReportFormat,
    acceptedBase,
    schema: STAGE_ARTIFACT_SCHEMA,
    schemaVersion: STAGE_ARTIFACT_SCHEMA_VERSION,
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
      runs: opts.runs,
      runsByCase: opts.runsByCase,
      warmups: opts.warmups,
      ttlMs: opts.ttlMs,
      measuredMemory: opts.measureMemory,
      measuredRetention: opts.measureRetention,
    },
    methods: {
      directCombined: "single stage_combined plan() evaluation: tokenize/parse/index/buildres share immutable SIMON values internally; no host artifact export/import.",
      directArtifact: "stage_syntax plan() -> frozen artifact -> stage_resolve plan() event snapshot; no JSON serialization.",
      serialized: "stage_syntax plan() -> JSON.stringify -> JSON.parse -> stage_resolve plan() event snapshot; includes serialization bytes and one extra copy.",
      copies: "Boundary-level transfer counts: artifact export (syntax state -> host JS), JSON serialization/parse, and resolver event snapshot (host JS -> SIMON). Direct combined has zero syntax->resolution boundary copies; internal evaluator allocations are reported separately by fuel/allocations. Not an allocator-level instrumentation.",
      timing: "performance.now() wall-clock around one warmup + measured runs per case/mode; self uses 2 runs, other cases 5 runs; raw samples retained.",
      memory: "fresh Node child with --expose-gc; maxRSS includes startup/bootstrap parse baseline; heapUsed after GC before, after one run, and after release/drop.",
      retention: "fresh Node child with --expose-gc; artifact created once, repeated resolutions with GC after each, heap samples retained, then release/drop and final GC; release:false controls show retained artifact memory.",
      limits: "Reader/live/default limits unchanged. Offline stage driver overrides maxActionPayloadBytes to 12,000,000 (local maxStateBytes) only for stage plan() event payloads carrying tokens/index; DEFAULT_LIMITS.maxActionPayloadBytes remains 65,536.",
      sourceNormalization: "self uses the accepted CRLF profile fixture; score/branches are LF-normalized for reproducible report bytes. Codec/artifact semantics are exact for supplied code units.",
      aggregate: "Aggregate copy/fuel/alloc sums are sums across independent case runs, not one shared cumulative budget.",
    },
    limits: {
      readerDefaults: {
        maxSourceBytes: 32768,
        maxStringLength: 8192,
        maxNesting: 32,
        maxAstNodes: 2000,
        maxActionPayloadBytes: 65536,
      },
      localStageLimits: { ...stageLimits },
      stageProgramBytes,
      stageProgramMaxSourceBytes: limits.maxSourceBytes,
      readerBudgetsChanged: false,
      permissionsChanged: false,
      offlineActionPayloadOverride: {
        from: 65536,
        to: stageLimits.maxActionPayloadBytes,
        scope: "offline stage driver plan() event payloads only",
        reason: "serialized/direct-artifact resolver event carries tokens+index; self index/tokens exceed 65,536-byte default; 12,000,000 matches local maxStateBytes",
      },
    },
    cases: caseReports,
    aggregate,
    eventsOptIn,
    retention,
    adversarial: contractAdversarial(),
    limitations: [
      "Cross-plan zero-copy sharing is not available: plan() deep-copies/freezes event payloads and exports fresh plain state. Direct sharing is confined to one SIMON evaluation (stage_combined); direct-artifact/serialized paths necessarily copy at host boundaries.",
      "No global handle registry: ownership is the explicit frozen artifact + local lease; release drops the lease reference; expiry is explicit expiresAt.",
      "Copy counts are boundary-level transfers (tokens/nodes/events/serialized bytes), not runtime allocator instrumentation.",
      "Offline stage driver overrides maxActionPayloadBytes locally for artifact event payloads; reader/live/default limits and permissions are unchanged.",
      "Artifact revision hashes source, tokens, events (when included), index, and parse metadata; events are opt-in for new internal calls; existing parseSource/on parse still return full events.",
      "Cumulative resource charging is enforced across stages by subtracting spent fuel/allocations from the local limits; exact refusal codes can differ between one-call direct and two-call serialized paths when the budget cuts between stages.",
      "Peak memory is child maxRSS including startup/bootstrap compile/parse baseline; heap deltas are GC-influenced.",
      "No production driver, parser, resolver, TypeScript reference, module loading or permission changes.",
    ],
  };
}

function parseCli(argv) {
  const opts = {};
  const value = (name) => {
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === name && i + 1 < argv.length) return argv[i + 1];
      if (argv[i].startsWith(name + "=")) return argv[i].slice(name.length + 1);
    }
    return undefined;
  };
  const runs = value("--runs");
  if (runs !== undefined) opts.runs = Number(runs);
  const warmups = value("--warmups");
  if (warmups !== undefined) opts.warmups = Number(warmups);
  const cases = value("--cases");
  if (cases !== undefined) opts.cases = cases.split(",").map((s) => s.trim()).filter(Boolean);
  if (argv.includes("--no-memory")) opts.measureMemory = false;
  if (argv.includes("--no-retention")) opts.measureRetention = false;
  const output = value("--output");
  if (output !== undefined) opts.output = output;
  const memoryCase = value("--memory-case");
  if (memoryCase !== undefined) opts.memoryCase = memoryCase;
  const mode = value("--mode");
  if (mode !== undefined) opts.mode = mode;
  const retentionCase = value("--retention-case");
  if (retentionCase !== undefined) opts.retentionCase = retentionCase;
  const retentionRuns = value("--runs");
  if (retentionRuns !== undefined) opts.retentionRuns = Number(retentionRuns);
  const releaseFlag = value("--release");
  if (releaseFlag !== undefined) opts.release = releaseFlag === "true";
  return opts;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  try {
    const cli = parseCli(process.argv.slice(2));
    if (cli.memoryCase) {
      process.stdout.write(JSON.stringify(memoryProbe(cli.memoryCase, cli.mode)) + "\n");
    } else if (cli.retentionCase) {
      process.stdout.write(JSON.stringify(retentionProbe(cli.retentionCase, cli.mode, cli.retentionRuns ?? 5, cli.release ?? true)) + "\n");
    } else {
      const report = runStageMeasure(cli);
      const json = JSON.stringify(report, null, 2) + "\n";
      if (cli.output) writeFileSync(resolve(cli.output), json);
      else process.stdout.write(json);
    }
  } catch (error) {
    process.stderr.write((error && error.stack) || String(error) + "\n");
    process.exitCode = 1;
  }
}
