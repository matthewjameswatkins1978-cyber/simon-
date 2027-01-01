// Packet-specific checks for PI-SIMON-008A profiling report and driver.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LIMITS } from "../../../dist/src/runtime.js";
import { limits } from "./engine.mjs";
import { acceptedBase, profileCases, profileFormat, profileStageIds } from "./profile-fixtures.mjs";
import { runProfile } from "./profile.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const reportPath = process.argv[2] ? resolve(process.argv[2]) : resolve(root, "profile-report.json");
const report = JSON.parse(readFileSync(reportPath, "utf8"));
const fixtureCases = profileCases();
const fixtureById = new Map(fixtureCases.map((item) => [item.id, item]));

function median(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

assert.equal(report.format, profileFormat, "report format");
assert.equal(report.acceptedBase, acceptedBase, "accepted base");
assert.equal(report.fixtureFormat, "pi-simon-008a-fixtures-v1", "fixture format");
assert.match(report.node, /^v\d+\.\d+\.\d+/, "runtime version");
assert.equal(report.runtime.node, report.node, "runtime node consistent");
assert.ok(report.runtime.platform && report.runtime.architecture && report.runtime.cpuModel && report.runtime.cpuCount > 0, "runtime metadata");
assert.ok(report.runtime.totalMemoryBytes > 0, "total memory metadata");
assert.equal(report.config.runsPerCaseStage, 5, "five measured runs per case/stage");
assert.equal(report.config.warmupsPerCaseStage, 1, "one warmup per case/stage");
assert.equal(report.config.evaluationRuns, 5, "five evaluation separations");
assert.equal(report.config.encodingRuns, 5, "five encoding samples");
assert.equal(report.config.measuredMemory, true, "memory measured");
assert.equal(report.config.measuredStackCounts, true, "stack counts measured");
assert.equal(report.config.verifiedAgainstAcceptedDriver, true, "accepted driver verification enabled");
assert.equal(typeof report.methods.sampling, "string", "sampling method");
assert.equal(typeof report.methods.evaluation, "string", "evaluation method");
assert.equal(typeof report.methods.encoding, "string", "encoding method");
assert.equal(typeof report.methods.peakMemory, "string", "peak memory method");
assert.match(report.methods.peakMemory, /maxRSS/, "peak method names maxRSS");

const expectedLimits = {
  maxSourceBytes: 90112,
  maxStringLength: 90112,
  maxListLength: 400000,
  maxAstNodes: 18000,
  maxFuel: 150000000,
  maxStateBytes: 12000000,
  maxAllocations: 5000000,
  maxNesting: 64,
};
assert.deepEqual(report.limits, expectedLimits, "local offline limits unchanged from accepted 008");
assert.deepEqual(limits, expectedLimits, "engine local offline limits unchanged");
assert.equal(DEFAULT_LIMITS.maxSourceBytes, 32768, "reader maxSourceBytes unchanged");
assert.equal(DEFAULT_LIMITS.maxStringLength, 8192, "reader maxStringLength unchanged");
assert.equal(DEFAULT_LIMITS.maxNesting, 32, "reader maxNesting unchanged");
assert.equal(DEFAULT_LIMITS.maxAstNodes, 2000, "reader maxAstNodes unchanged");
assert.equal(DEFAULT_LIMITS.maxFuel, 50000, "reader maxFuel unchanged");
assert.equal(DEFAULT_LIMITS.maxListLength, 2000, "reader maxListLength unchanged");
assert.equal(DEFAULT_LIMITS.maxStateBytes, 65536, "reader maxStateBytes unchanged");
assert.equal(DEFAULT_LIMITS.maxAllocations, 10000, "reader maxAllocations unchanged");
assert.equal(report.readerAndPermissionPolicy.readerBudgetsChanged, false, "reader budgets not changed");
assert.equal(report.readerAndPermissionPolicy.hostPermissionsChanged, false, "host permissions not changed");

const requiredCaseIds = ["self", "repeat-4", "repeat-8", "repeat-16", "repeat-32", "equal-token-shallow", "equal-token-deep"];
const caseById = new Map(report.cases.map((item) => [item.id, item]));
for (const id of requiredCaseIds) assert.ok(caseById.has(id), "required case present: " + id);
for (const caseReport of report.cases) {
  const fixture = fixtureById.get(caseReport.id);
  assert.ok(fixture, "fixture metadata exists: " + caseReport.id);
  assert.equal(caseReport.bytes, fixture.bytes, caseReport.id + " fixture bytes");
  assert.equal(caseReport.sha256, fixture.sha256, caseReport.id + " fixture sha256");
  for (const stage of profileStageIds) {
    const row = caseReport.measurements.find((item) => item.stage === stage);
    assert.ok(row, caseReport.id + " stage present: " + stage);
    assert.equal(row.warmups, 1, caseReport.id + "/" + stage + " warmups");
    assert.equal(row.runs, 5, caseReport.id + "/" + stage + " runs");
    assert.equal(row.samplesMs.length, 5, caseReport.id + "/" + stage + " raw samples");
    assert.ok(Math.abs(row.medianMs - median(row.samplesMs)) < 0.01, caseReport.id + "/" + stage + " median matches raw samples");
    assert.ok(row.minMs <= row.medianMs && row.medianMs <= row.maxMs, caseReport.id + "/" + stage + " min/median/max");
    assert.ok(row.fuel > 0 && row.allocations > 0, caseReport.id + "/" + stage + " fuel and allocations");
    assert.ok(row.maxCallDepthReached >= 1, caseReport.id + "/" + stage + " call depth");
    assert.ok(Number.isInteger(row.outputBytes) && row.outputBytes > 0, caseReport.id + "/" + stage + " output bytes");
    assert.equal(row.outputBytes, row.encoding.outputBytes, caseReport.id + "/" + stage + " encoding output bytes");
    assert.ok(row.evaluationSamplesMs.length === 5, caseReport.id + "/" + stage + " evaluation samples");
    assert.ok(row.evaluationMedianMs > 0 && row.evaluationFuel > 0 && row.evaluationAllocations > 0, caseReport.id + "/" + stage + " evaluation metrics");
    assert.ok(row.boundaryConversionEstimateMs >= 0, caseReport.id + "/" + stage + " boundary estimate non-negative");
    assert.ok(row.boundaryConversionFuelEstimate >= 0, caseReport.id + "/" + stage + " boundary fuel estimate");
    assert.equal(row.encoding.jsonStringifySamplesMs.length, 5, caseReport.id + "/" + stage + " encoding samples");
    assert.equal(row.encoding.utf8EncodeSamplesMs.length, 5, caseReport.id + "/" + stage + " utf8 samples");
    assert.ok(row.encoding.totalMedianMs >= 0, caseReport.id + "/" + stage + " encoding median");
    assert.ok(Number.isFinite(row.peakMemoryKiB) && row.peakMemoryKiB > 0, caseReport.id + "/" + stage + " peak memory");
    assert.equal(row.peakMemoryMethod, report.methods.peakMemory, caseReport.id + "/" + stage + " peak method");
    assert.ok(Array.isArray(row.shape.keys) && row.shape.keys.length > 0, caseReport.id + "/" + stage + " shape keys");
    assert.ok(row.stackCopies, caseReport.id + "/" + stage + " stack copies attached");
    for (const key of ["pendingListOps", "pendingListElements", "indexReverseStackOps", "indexReverseStackElements", "indexBuildStackOps", "indexBuildStackElements"]) {
      assert.ok(Number.isInteger(row.stackCopies[key]) && row.stackCopies[key] >= 0, caseReport.id + "/" + stage + " " + key);
    }
  }
  const byStage = Object.fromEntries(caseReport.measurements.map((row) => [row.stage, row]));
  const scan = byStage.scan;
  const parse = byStage.parse;
  const index = byStage["index-no-events"];
  const full = byStage.full;
  const resolution = byStage.resolve;

  assert.equal(scan.shape.hasEvents, false, caseReport.id + " scan no events");
  assert.equal(scan.shape.nodes, null, caseReport.id + " scan no index");
  assert.equal(parse.shape.events > 0, true, caseReport.id + " parse events");
  assert.equal(parse.shape.nodes, null, caseReport.id + " parse no index");
  assert.equal(index.shape.hasEvents, false, caseReport.id + " index events omitted");
  assert.equal(index.shape.events, null, caseReport.id + " index no events value");
  assert.ok(index.shape.nodes >= 0, caseReport.id + " index nodes present");
  assert.equal(full.shape.hasEvents, true, caseReport.id + " full events present");
  assert.ok(full.shape.events > 0 && full.shape.nodes >= 0, caseReport.id + " full events and index");
  assert.equal(resolution.shape.hasEvents, false, caseReport.id + " resolve no events output");
  assert.equal(resolution.shape.tokens, null, caseReport.id + " resolve no tokens output");

  assert.equal(scan.verification.tokensMatchFull, true, caseReport.id + " scan verification");
  assert.equal(parse.verification.tokensMatchFull, true, caseReport.id + " parse token verification");
  assert.equal(parse.verification.eventsMatchFull, true, caseReport.id + " parse event verification");
  assert.equal(parse.verification.parseDecisionMatchFull, true, caseReport.id + " parse decision verification");
  assert.equal(index.verification.tokensMatchFull, true, caseReport.id + " index token verification");
  assert.equal(index.verification.indexMatchFull, true, caseReport.id + " index verification");
  assert.equal(index.verification.eventsOmitted, true, caseReport.id + " index omitted verification");
  assert.equal(full.verification.acceptedDriverMatch, true, caseReport.id + " full accepted driver");
  assert.equal(full.verification.tokensMatchFull, true, caseReport.id + " full tokens");
  assert.equal(full.verification.eventsMatchFull, true, caseReport.id + " full events");
  assert.equal(full.verification.indexMatchFull, true, caseReport.id + " full index");
  assert.equal(full.verification.diagnosticMatchFull, true, caseReport.id + " full diagnostic");
  assert.equal(full.verification.fuelMatchAccepted, true, caseReport.id + " full fuel accepted");
  assert.equal(resolution.verification.acceptedDriverMatch, true, caseReport.id + " resolution accepted driver");
  assert.equal(resolution.verification.fuelMatchAccepted, true, caseReport.id + " resolution fuel accepted");
  assert.equal(resolution.verification.allocationsMatchAccepted, true, caseReport.id + " resolution allocations accepted");
  assert.equal(caseReport.instrumentation.verification.ok, true, caseReport.id + " instrumentation verified");
  assert.ok(caseReport.instrumentation.verification.checks.length >= 4, caseReport.id + " instrumentation checks");

  assert.equal(scan.stackCopies.pendingListOps, 0, caseReport.id + " scan pending zero");
  assert.equal(scan.stackCopies.indexReverseStackOps, 0, caseReport.id + " scan index zero");
  assert.ok(parse.stackCopies.pendingListOps > 0 && parse.stackCopies.pendingListElements > 0, caseReport.id + " parse pending counted");
  assert.equal(parse.stackCopies.indexReverseStackOps, 0, caseReport.id + " parse index zero");
  assert.ok(index.stackCopies.pendingListOps > 0 && index.stackCopies.indexReverseStackOps > 0 && index.stackCopies.indexBuildStackOps > 0, caseReport.id + " index stack copies counted");
  assert.deepEqual(index.stackCopies, full.stackCopies, caseReport.id + " index/full counts equal");
  assert.deepEqual(index.stackCopies, resolution.stackCopies, caseReport.id + " index/resolve counts equal");

  assert.equal(caseReport.tokens, full.shape.tokens, caseReport.id + " tokens metadata");
  assert.equal(caseReport.events, full.shape.events, caseReport.id + " events metadata");
  assert.equal(caseReport.nodes, full.shape.nodes, caseReport.id + " nodes metadata");
}

const self = caseById.get("self");
assert.equal(self.tokens, 12794, "self token count");
assert.equal(self.events, 72957, "self event count");
assert.equal(self.nodes, 30081, "self node count");
for (const count of [4, 8, 16, 32]) {
  const repeat = caseById.get("repeat-" + count);
  assert.equal(repeat.declarations, count, "repeat declarations");
  assert.equal(repeat.tokens, 25 * count, "repeat token count");
}

const shallow = caseById.get("equal-token-shallow");
const deep = caseById.get("equal-token-deep");
assert.equal(shallow.tokens, 135, "shallow tokens");
assert.equal(deep.tokens, 135, "deep tokens");
assert.equal(shallow.tokens, deep.tokens, "equal-token pair equal tokens");
assert.ok(shallow.bytes !== deep.bytes, "equal-token pair different bytes/depth");
assert.ok(deep.events > shallow.events, "deep events greater than shallow");
assert.ok(deep.nodes > shallow.nodes, "deep index nodes greater than shallow");
const shallowFull = shallow.measurements.find((row) => row.stage === "full");
const deepFull = deep.measurements.find((row) => row.stage === "full");
const shallowIndexCopies = shallowFull.stackCopies.indexReverseStackElements + shallowFull.stackCopies.indexBuildStackElements;
const deepIndexCopies = deepFull.stackCopies.indexReverseStackElements + deepFull.stackCopies.indexBuildStackElements;
assert.ok(deepFull.stackCopies.pendingListElements > shallowFull.stackCopies.pendingListElements * 10, "deep pending copies much larger than shallow");
assert.ok(deepIndexCopies > shallowIndexCopies * 10, "deep index stack copies much larger than shallow");

const pair = report.analysis.equalTokenCheck;
assert.ok(pair && pair.equalTokens === true && pair.tokenDelta === 0, "analysis equal token pair");
assert.equal(pair.shallow.tokens, 135, "analysis shallow tokens");
assert.equal(pair.deep.tokens, 135, "analysis deep tokens");
assert.ok(pair.deep.pendingListElements > pair.shallow.pendingListElements, "analysis deep pending copies");
assert.ok(pair.deep.indexStackElements > pair.shallow.indexStackElements, "analysis deep index copies");

assert.equal(report.analysis.stageRankingSelf.length, 5, "ranked five self stages");
for (let i = 1; i < report.analysis.stageRankingSelf.length; i++) {
  assert.ok(report.analysis.stageRankingSelf[i - 1].evaluationWorkEstimateMs >= report.analysis.stageRankingSelf[i].evaluationWorkEstimateMs, "stage ranking sorted descending");
}
assert.ok(report.analysis.componentRankingSelf.length >= 15, "ranked components");
for (let i = 1; i < report.analysis.componentRankingSelf.length; i++) {
  assert.ok(report.analysis.componentRankingSelf[i - 1].medianMs >= report.analysis.componentRankingSelf[i].medianMs, "component ranking sorted descending");
}
assert.ok(report.analysis.resolutionIncrement, "resolution increment analysis");
assert.ok(report.analysis.resolutionIncrement.selfResolveMedianMs > 0, "resolution median");
assert.ok(report.analysis.resolutionIncrement.buildresIncrementEstimateMs >= 0, "buildres increment");
assert.ok(report.analysis.stageRankingSelf.every((row) => row.medianMs > 0 && row.fuel > 0 && row.outputBytes > 0), "stage ranking metrics");

assert.ok(Array.isArray(report.cannotIsolate) && report.cannotIsolate.length >= 8, "cannot-isolate limitations recorded");
const caveatText = report.cannotIsolate.join(" ");
for (const phrase of ["plan()", "maxStateBytes", "JSON.stringify", "Resolution", "cumulative", "counters", "Wall-clock"]) {
  assert.ok(caveatText.includes(phrase), "cannot-isolate mentions " + phrase);
}
assert.ok(Array.isArray(report.stageDefinitions) && report.stageDefinitions.length === 5, "stage definitions");
assert.deepEqual(report.stageDefinitions.map((item) => item.id), profileStageIds, "stage order");

// Fast packet-specific smoke: two equal-token fixtures, all stages, counts, verification, one run.
const quick = runProfile({
  runs: 1,
  warmups: 1,
  evalRuns: 1,
  encodingRuns: 1,
  noopRuns: 1,
  measureMemory: false,
  measureCounts: true,
  verifyBaselines: true,
  cases: ["equal-token-shallow", "equal-token-deep"],
  stages: profileStageIds,
});
assert.equal(quick.cases.length, 2, "quick smoke cases");
assert.equal(quick.analysis.equalTokenCheck.equalTokens, true, "quick equal tokens");
for (const quickCase of quick.cases) {
  const fullReportCase = caseById.get(quickCase.id);
  assert.equal(quickCase.tokens, fullReportCase.tokens, quickCase.id + " quick token count");
  assert.equal(quickCase.events, fullReportCase.events, quickCase.id + " quick event count");
  assert.equal(quickCase.nodes, fullReportCase.nodes, quickCase.id + " quick node count");
  assert.equal(quickCase.instrumentation.verification.ok, true, quickCase.id + " quick instrumentation verification");
  for (const quickRow of quickCase.measurements) {
    const reportRow = fullReportCase.measurements.find((row) => row.stage === quickRow.stage);
    assert.equal(quickRow.fuel, reportRow.fuel, quickCase.id + "/" + quickRow.stage + " deterministic fuel");
    assert.equal(quickRow.allocations, reportRow.allocations, quickCase.id + "/" + quickRow.stage + " deterministic allocations");
    assert.equal(quickRow.outputBytes, reportRow.outputBytes, quickCase.id + "/" + quickRow.stage + " deterministic output bytes");
    assert.equal(quickRow.verification.acceptedDriverMatch ?? true, true, quickCase.id + "/" + quickRow.stage + " quick verification");
    assert.deepEqual(quickRow.stackCopies, reportRow.stackCopies, quickCase.id + "/" + quickRow.stage + " deterministic stack copies");
  }
}

// Stage subsets must compare with the accepted parser even without a timed full row.
const pairOptions = { cases: [shallow.id, deep.id], measureMemory: false, measureCounts: false,
  runs: 1, evalRuns: 1, encodingRuns: 1, noopRuns: 1 };
const scanOnly = runProfile({ ...pairOptions, stages: ["scan"] });
assert.ok(scanOnly.cases.every((c) => c.verification.stages.scan.tokensMatchFull));
assert.equal(scanOnly.analysis.equalTokenCheck.equalTokens, true);
const noCounters = runProfile({ ...pairOptions, stages: ["full"] });
assert.equal(noCounters.analysis.equalTokenCheck.deep.indexStackElements, null);
const unchecked = runProfile({ ...pairOptions, stages: ["scan"], verifyBaselines: false });
assert.equal(unchecked.analysis.equalTokenCheck, null);
assert.ok(unchecked.cases.every((c) => c.verification.stages.scan.skipped));
assert.throws(() => runProfile({ ...pairOptions, noopRuns: 0 }), /noopRuns/);
const lfSelf = fixtureById.get("self").source.replaceAll("\r\n", "\n");
assert.equal(profileCases(lfSelf)[0].sha256, fixtureById.get("self").sha256);

// Verify the child memory-probe CLI path works and emits the documented metric.
const probe = spawnSync(process.execPath, [fileURLToPath(new URL("./profile.mjs", import.meta.url)), "--memory-probe", "equal-token-shallow", "scan"], {
  encoding: "utf8",
  timeout: 120000,
});
assert.equal(probe.status, 0, "memory-probe CLI exit: " + (probe.stderr || ""));
const probeJson = JSON.parse(String(probe.stdout).trim().split(/\r?\n/).filter(Boolean).pop());
assert.equal(probeJson.caseId, "equal-token-shallow", "memory-probe case");
assert.equal(probeJson.stage, "scan", "memory-probe stage");
assert.ok(Number.isInteger(probeJson.maxRSSKiB) && probeJson.maxRSSKiB > 0, "memory-probe maxRSSKiB");
assert.ok(probeJson.fuel > 0 && probeJson.allocations > 0, "memory-probe metrics");

console.log(JSON.stringify({
  format: "pi-simon-008a-profile-check-v1",
  acceptedBase,
  reportCases: report.cases.length,
  reportStages: profileStageIds.length,
  equalToken: { tokens: shallow.tokens, deepEvents: deep.events, shallowEvents: shallow.events, deepNodes: deep.nodes, shallowNodes: shallow.nodes },
  quickSmokeCases: quick.cases.length,
  memoryProbeKiB: probeJson.maxRSSKiB,
}));
