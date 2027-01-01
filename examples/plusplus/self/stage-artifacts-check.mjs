// Packet-specific contract tests for PI-SIMON-008C immutable compiler-data stages.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_LIMITS } from "../../../dist/src/runtime.js";
import { limits, parseSource, resolveSource, source as selfSource } from "./engine.mjs";
import { profileCases } from "./profile-fixtures.mjs";
import {
  DEFAULT_ARTIFACT_TTL_MS,
  STAGE_ARTIFACT_SCHEMA,
  STAGE_ARTIFACT_SCHEMA_VERSION,
  StageArtifactError,
  compareRuns,
  createArtifact,
  createCumulativeBudget,
  deserializeArtifact,
  normalizeRefusal,
  resolveArtifact,
  runDirectArtifact,
  runDirectCombined,
  runSerializedArtifact,
  serializeArtifact,
  stageLimits,
  stageProgramBytes,
} from "./stage-artifacts.mjs";

const readSelf = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const stripMetrics = (resolution) => {
  const { metrics, ...rest } = resolution;
  return rest;
};
const acceptedParse = (source) => {
  const p = parseSource(source);
  return { ok: p.ok, problem: p.problem, offset: p.offset, diagnostic: p.diagnostic };
};
const acceptedResolution = (source) => stripMetrics(resolveSource(source).resolution);

function expectThrows(code, fn, label) {
  let threw = null;
  try {
    fn();
  } catch (error) {
    threw = error;
  }
  assert.ok(threw, label + " should throw " + code);
  assert.ok(threw instanceof StageArtifactError, label + " should throw StageArtifactError, got " + threw);
  assert.equal(threw.code, code, label + " code: " + threw.message);
  return threw;
}

function expectRefusal(code, result, label) {
  assert.equal(result.ok, false, label + " should refuse");
  assert.equal(result.refusal?.code, code, label + " refusal code: " + JSON.stringify(result.refusal));
  assert.equal(result.resolution, undefined, label + " refusal must not return bindings");
  return result;
}

// Local bootstrap/limit invariants.
assert.equal(stageProgramBytes <= limits.maxSourceBytes, true, "stage program fits local maxSourceBytes");
assert.equal(stageLimits.maxSourceBytes, 90112, "local source limit unchanged");
assert.equal(stageLimits.maxStringLength, 90112, "local string limit unchanged");
assert.equal(stageLimits.maxListLength, 400000, "local list limit unchanged");
assert.equal(stageLimits.maxAstNodes, 18000, "local AST limit unchanged");
assert.equal(stageLimits.maxFuel, 150000000, "local fuel limit unchanged");
assert.equal(stageLimits.maxStateBytes, 12000000, "local state limit unchanged");
assert.equal(stageLimits.maxAllocations, 5000000, "local allocation limit unchanged");
assert.equal(stageLimits.maxNesting, 64, "local nesting limit unchanged");
assert.equal(stageLimits.maxActionPayloadBytes, 12000000, "offline stage event payload override");
assert.equal(DEFAULT_LIMITS.maxActionPayloadBytes, 65536, "reader/default action payload unchanged");
assert.equal(DEFAULT_LIMITS.maxSourceBytes, 32768, "reader maxSourceBytes unchanged");
assert.equal(DEFAULT_LIMITS.maxStringLength, 8192, "reader maxStringLength unchanged");
assert.equal(DEFAULT_LIMITS.maxNesting, 32, "reader maxNesting unchanged");
assert.equal(DEFAULT_LIMITS.maxAstNodes, 2000, "reader maxAstNodes unchanged");
assert.equal(STAGE_ARTIFACT_SCHEMA, "pi-simon-008c-stage-artifact-v1");
assert.equal(STAGE_ARTIFACT_SCHEMA_VERSION, 1);
assert.equal(DEFAULT_ARTIFACT_TTL_MS, 300000);

const score = readFileSync(new URL("../score.simon", import.meta.url), "utf8");
const branches = readFileSync(new URL("../branches.simon", import.meta.url), "utf8");
const unicode = "// 🎵 café 😀\nfn note()->text {\n  \"🎵 café \\u12AB\"\n}\n";
const malformed = "fn f()->num {1 + }";
const unbound = "fn f()->num { missing }";
const ambiguous = "type C= | A {x:num} | B {x:num}\nfn f(c:C)->num { match c { A {x} | B {x} => x } }";

const cases = [
  { id: "score", source: score, parseOk: true, resolutionValid: true },
  { id: "branches", source: branches, parseOk: true, resolutionValid: true },
  { id: "unicode", source: unicode, parseOk: true, resolutionValid: true },
  { id: "empty", source: "", parseOk: true, resolutionValid: true },
  { id: "malformed", source: malformed, parseOk: false, resolutionValid: false },
  { id: "unbound", source: unbound, parseOk: true, resolutionValid: false },
  { id: "ambiguous-pattern", source: ambiguous, parseOk: true, resolutionValid: false },
  { id: "self", source: selfSource, parseOk: true, resolutionValid: true },
];

const caseResults = new Map();
for (const item of cases) {
  const cmp = compareRuns(item.source, { ttlMs: 60000 });
  caseResults.set(item.id, {
    directFuel: cmp.directCombined.cumulative.fuelUsed,
    serializedFuel: cmp.serialized.cumulative.fuelUsed,
    serializedBytes: cmp.serialized.serializedBytes,
  });
  assert.equal(cmp.ok, true, item.id + " all modes completed");
  assert.equal(cmp.equal, true, item.id + " direct and serialized equal: " + JSON.stringify(cmp.equalDetails));
  assert.deepEqual(cmp.directCombined.parse, cmp.directArtifact.parse, item.id + " direct parse equality");
  assert.deepEqual(cmp.directCombined.parse, cmp.serialized.parse, item.id + " serialized parse equality");
  assert.deepEqual(cmp.directCombined.resolution, cmp.directArtifact.resolution, item.id + " direct resolution equality");
  assert.deepEqual(cmp.directCombined.resolution, cmp.serialized.resolution, item.id + " serialized resolution equality");
  assert.equal(cmp.serialized.parse.ok, item.parseOk, item.id + " expected parse ok");
  assert.equal(cmp.serialized.resolution.valid, item.resolutionValid, item.id + " expected resolution valid");
  assert.deepEqual(cmp.serialized.parse, acceptedParse(item.source), item.id + " parse matches accepted driver");
  assert.deepEqual(cmp.serialized.resolution, acceptedResolution(item.source), item.id + " bindings match accepted driver");

  const direct = cmp.directCombined;
  const artifact = cmp.directArtifact;
  const serialized = cmp.serialized;
  assert.equal(direct.copies.planCalls, 1, item.id + " combined plan calls");
  assert.equal(direct.copies.artifactExports, 0, item.id + " combined no artifact export");
  assert.equal(direct.copies.artifactImports, 0, item.id + " combined no artifact import");
  assert.equal(direct.copies.tokenCopies, 0, item.id + " combined no token copies");
  assert.equal(direct.copies.nodeCopies, 0, item.id + " combined no node copies");
  assert.equal(direct.copies.serializedBytes, 0, item.id + " combined no serialization");
  assert.equal(artifact.copies.planCalls, 2, item.id + " direct artifact plan calls");
  assert.equal(artifact.copies.artifactExports, 1, item.id + " direct artifact export");
  assert.equal(artifact.copies.artifactImports, 1, item.id + " direct artifact import");
  assert.equal(artifact.copies.jsonSerializations, 0, item.id + " direct artifact no JSON");
  assert.equal(artifact.copies.tokenCopies, 2 * artifact.artifact.tokens.length, item.id + " direct artifact token copies");
  assert.equal(artifact.copies.nodeCopies, 2 * artifact.artifact.index.nodes.length, item.id + " direct artifact node copies");
  assert.equal(serialized.copies.planCalls, 2, item.id + " serialized plan calls");
  assert.equal(serialized.copies.artifactExports, 1, item.id + " serialized export");
  assert.equal(serialized.copies.artifactImports, 1, item.id + " serialized import");
  assert.equal(serialized.copies.jsonSerializations, 1, item.id + " serialized JSON stringify");
  assert.equal(serialized.copies.jsonParses, 1, item.id + " serialized JSON parse");
  assert.equal(serialized.copies.tokenCopies, 3 * serialized.artifact.tokens.length, item.id + " serialized token copies");
  assert.equal(serialized.copies.nodeCopies, 3 * serialized.artifact.index.nodes.length, item.id + " serialized node copies");
  assert.equal(serialized.copies.serializedBytes, serialized.serializedBytes, item.id + " serialized byte audit");
  assert.ok(serialized.serializedBytes > 0, item.id + " serialized bytes positive");
  assert.ok(serialized.cumulative.fuelUsed >= direct.cumulative.fuelUsed, item.id + " cumulative fuel >= direct");
  assert.ok(serialized.cumulative.allocationsUsed >= direct.cumulative.allocationsUsed, item.id + " cumulative allocations >= direct");
  assert.ok(serialized.cumulative.fuelUsed <= stageLimits.maxFuel, item.id + " cumulative fuel within limit");
  assert.ok(serialized.cumulative.allocationsUsed <= stageLimits.maxAllocations, item.id + " cumulative allocations within limit");
  assert.equal(serialized.cumulative.calls, 2, item.id + " serialized cumulative calls");
  assert.equal(direct.cumulative.calls, 1, item.id + " combined cumulative calls");
  if (artifact.lease) artifact.lease.release();
  assert.equal(artifact.lease?.released, true, item.id + " direct artifact lease released");
}

// Artifact shape, immutability, ownership, expiry and revision.
const created = createArtifact(score, { ttlMs: 60000, now: 1000, includeEvents: false });
assert.equal(created.ok, true, "score artifact created");
const art = created.artifact;
assert.equal(art.schema, STAGE_ARTIFACT_SCHEMA, "artifact schema");
assert.equal(art.schemaVersion, STAGE_ARTIFACT_SCHEMA_VERSION, "artifact schema version");
assert.match(art.revision, /^sha256:[0-9a-f]{64}$/, "artifact revision format");
assert.equal(art.eventsIncluded, false, "default events omitted");
assert.equal(art.events.length, 0, "default events empty");
assert.equal(art.parse.ok, true, "artifact parse ok");
assert.equal(art.createdAt, 1000, "artifact createdAt");
assert.equal(art.expiresAt, 61000, "artifact expiresAt");
assert.equal(Object.isFrozen(art), true, "artifact top frozen");
assert.equal(Object.isFrozen(art.tokens), true, "artifact tokens frozen");
assert.equal(Object.isFrozen(art.tokens[0]), true, "artifact token frozen");
assert.equal(Object.isFrozen(art.index), true, "artifact index frozen");
assert.equal(Object.isFrozen(art.index.nodes), true, "artifact nodes frozen");
assert.equal(Object.isFrozen(art.index.nodes[0]), true, "artifact node frozen");
assert.equal(Object.isFrozen(art.parse), true, "artifact parse frozen");
assert.equal(Object.isFrozen(art.parse.diagnostic), true, "artifact diagnostic frozen");
assert.equal(art.eventsIncluded, false, "artifact eventsIncluded false");

const scoreWithEvents = createArtifact(score, { ttlMs: 60000, now: 1000, includeEvents: true });
assert.equal(scoreWithEvents.ok, true, "events artifact created");
assert.equal(scoreWithEvents.artifact.eventsIncluded, true, "eventsIncluded true");
assert.deepEqual(scoreWithEvents.artifact.events, parseSource(score).events, "opt-in events match accepted parser");
assert.ok(scoreWithEvents.artifact.events.length > 0, "opt-in events nonempty");
assert.equal(scoreWithEvents.artifact.events.length, parseSource(score).events.length, "opt-in event count");
assert.ok(Buffer.byteLength(JSON.stringify(scoreWithEvents.artifact), "utf8") > Buffer.byteLength(JSON.stringify(art), "utf8"), "events artifact larger");

// Direct artifact resolve matches serialized and accepted.
const directArtifact = resolveArtifact(created.lease, { now: 1000 });
assert.equal(directArtifact.ok, true, "direct artifact resolve");
assert.deepEqual(directArtifact.resolution, acceptedResolution(score), "direct artifact bindings match accepted");
const json = serializeArtifact(art, { now: 1000 });
const deserialized = deserializeArtifact(json, { now: 1000 });
assert.equal(deserialized.revision, art.revision, "serialized artifact revision preserved");
assert.equal(Object.isFrozen(deserialized), true, "deserialized artifact frozen");
const serializedResolved = resolveArtifact(deserialized, { now: 1000 });
assert.equal(serializedResolved.ok, true, "deserialized artifact resolve");
assert.deepEqual(serializedResolved.resolution, directArtifact.resolution, "deserialized resolution equal");

// Wrong revision, incompatible schema, expired data, released data, malformed JSON.
const badRevision = { ...art, revision: "sha256:" + "0".repeat(64) };
expectRefusal("REVISION_MISMATCH", resolveArtifact(badRevision, { now: 1000 }), "wrong revision resolve");
expectThrows("REVISION_MISMATCH", () => serializeArtifact(badRevision, { now: 1000 }), "wrong revision serialize");
const badRevisionJson = JSON.stringify({ ...art, revision: badRevision.revision });
expectThrows("REVISION_MISMATCH", () => deserializeArtifact(badRevisionJson, { now: 1000 }), "wrong revision deserialize");
const mutatedSource = { ...art, source: art.source + " " };
expectRefusal("REVISION_MISMATCH", resolveArtifact(mutatedSource, { now: 1000 }), "mutated source resolve");
const mutatedTokens = { ...art, tokens: art.tokens.map((token, index) => index === 0 ? { ...token, raw: token.raw + "x" } : token) };
expectRefusal("REVISION_MISMATCH", resolveArtifact(mutatedTokens, { now: 1000 }), "mutated tokens resolve");
const mutatedJson = JSON.stringify({ ...art, source: art.source + " " });
expectThrows("REVISION_MISMATCH", () => deserializeArtifact(mutatedJson, { now: 1000 }), "mutated source deserialize");

const badSchema = { ...art, schema: "pi-simon-008c-stage-artifact-v2" };
expectRefusal("INCOMPATIBLE_SCHEMA", resolveArtifact(badSchema, { now: 1000 }), "incompatible schema resolve");
expectThrows("INCOMPATIBLE_SCHEMA", () => serializeArtifact(badSchema, { now: 1000 }), "incompatible schema serialize");
expectThrows("INCOMPATIBLE_SCHEMA", () => deserializeArtifact(JSON.stringify(badSchema), { now: 1000 }), "incompatible schema deserialize");
const badSchemaVersion = { ...art, schemaVersion: 2 };
expectRefusal("INCOMPATIBLE_SCHEMA", resolveArtifact(badSchemaVersion, { now: 1000 }), "incompatible schema version resolve");
expectThrows("INCOMPATIBLE_SCHEMA", () => deserializeArtifact(JSON.stringify(badSchemaVersion), { now: 1000 }), "incompatible schema version deserialize");

expectRefusal("ARTIFACT_EXPIRED", resolveArtifact(art, { now: art.expiresAt }), "expired resolve at expiresAt");
expectRefusal("ARTIFACT_EXPIRED", resolveArtifact(art, { now: art.expiresAt + 1 }), "expired resolve after expiresAt");
assert.equal(resolveArtifact(art, { now: art.expiresAt - 1 }).ok, true, "not expired before expiresAt");
expectThrows("ARTIFACT_EXPIRED", () => serializeArtifact(art, { now: art.expiresAt }), "expired serialize");
const expiringJson = serializeArtifact(art, { now: art.expiresAt - 1 });
expectThrows("ARTIFACT_EXPIRED", () => deserializeArtifact(expiringJson, { now: art.expiresAt }), "expired deserialize");

const lease = created.lease;
assert.equal(lease.released, false, "lease initially active");
assert.equal(lease.artifact, art, "lease holds artifact");
lease.release();
assert.equal(lease.released, true, "lease released");
assert.equal(lease.artifact, null, "lease drops artifact reference");
assert.equal(lease.release(), true, "lease release idempotent");
expectRefusal("ARTIFACT_RELEASED", resolveArtifact(lease, { now: 1000 }), "released lease resolve");
const otherLease = createArtifact(branches, { ttlMs: 60000, now: 1000 }).lease;
lease.release();
assert.equal(resolveArtifact(otherLease, { now: 1000 }).ok, true, "release is per-artifact not global");
otherLease.release();

expectThrows("INVALID_ARTIFACT_JSON", () => deserializeArtifact("{", { now: 1000 }), "malformed JSON");
expectThrows("INVALID_ARTIFACT_JSON", () => deserializeArtifact("not json", { now: 1000 }), "non-JSON text");
expectThrows("INVALID_ARTIFACT_JSON", () => deserializeArtifact(null, { now: 1000 }), "non-string artifact");
expectThrows("INVALID_OPTIONS", () => createArtifact(score, { ttlMs: 0 }), "zero ttl");
expectThrows("INVALID_OPTIONS", () => createArtifact(score, { ttlMs: -1 }), "negative ttl");
expectThrows("INVALID_OPTIONS", () => createArtifact(score, { now: -1 }), "negative now");
expectThrows("INVALID_OPTIONS", () => createArtifact(score, { now: 1.5 }), "fractional now");

// Direct and serialized paths use the same lifetime and revision checks.
expectRefusal("INVALID_OPTIONS", resolveArtifact(art, { now: NaN }), "invalid clock");
expectThrows("INVALID_OPTIONS", () => createArtifact("", { now: 1, ttlMs: Number.MAX_SAFE_INTEGER }), "unsafe expiry");
expectRefusal("ARTIFACT_NOT_YET_VALID", resolveArtifact(art, { now: 999 }), "before creation");
expectRefusal("REVISION_MISMATCH", resolveArtifact({ ...art, expiresAt: art.expiresAt + 1 }, { now: art.expiresAt }), "changed expiry");
expectRefusal("INVALID_ARTIFACT", resolveArtifact(Object.freeze(structuredClone(art)), { now: 1000 }), "shallow freeze");
for (const field of ["tokens", "events", "nodes"]) {
  const broken = structuredClone(scoreWithEvents.artifact);
  (field === "nodes" ? broken.index.nodes : broken[field])[0] = null;
  expectRefusal("INVALID_ARTIFACT", resolveArtifact(broken, { now: 1000 }), "invalid " + field);
  expectThrows("INVALID_ARTIFACT", () => deserializeArtifact(JSON.stringify(broken), { now: 1000 }), "serialized " + field);
}
const realClock = Date.now;
try {
  for (const run of [runDirectArtifact, runSerializedArtifact]) {
    let clock = 10;
    Date.now = () => clock++;
    expectRefusal("ARTIFACT_EXPIRED", run("", { ttlMs: 1 }), "expired during syntax");
  }
} finally {
  Date.now = realClock;
}

// Budget refusals: first-stage refusal identical; second-stage cumulative refusal enforced.
const lowBudgetCompare = compareRuns(score, { ttlMs: 60000, limits: { maxFuel: 1000 } });
assert.equal(lowBudgetCompare.ok, false, "low budget compare refuses");
assert.equal(lowBudgetCompare.equal, true, "low budget direct/serialized refusal equal: " + JSON.stringify(lowBudgetCompare.equalDetails));
assert.equal(normalizeRefusal(lowBudgetCompare.directCombined).category, "budget", "direct low budget category");
assert.equal(normalizeRefusal(lowBudgetCompare.directCombined).code, "FUEL_EXHAUSTED", "direct low budget code");
assert.equal(normalizeRefusal(lowBudgetCompare.serialized).code, "FUEL_EXHAUSTED", "serialized low budget code");
assert.equal(lowBudgetCompare.serialized.resolution, undefined, "serialized low budget no bindings");

const syntaxFuel = created.metrics.fuelUsed;
const exactBudget = createCumulativeBudget({ maxFuel: syntaxFuel });
const exactArtifact = createArtifact(score, { ttlMs: 60000, now: 1000, budget: exactBudget });
assert.equal(exactArtifact.ok, true, "exact syntax fuel stage succeeds");
assert.equal(exactBudget.fuelUsed, syntaxFuel, "exact syntax fuel charged");
const exhausted = resolveArtifact(exactArtifact.lease, { now: 1000, budget: exactBudget });
expectRefusal("CUMULATIVE_BUDGET_EXHAUSTED", exhausted, "cumulative second-stage budget exhausted");
assert.equal(exactBudget.fuelUsed, syntaxFuel, "exhausted stage did not spend fuel");
const directExact = runDirectCombined(score, { limits: { maxFuel: syntaxFuel } });
expectRefusal("FUEL_EXHAUSTED", directExact, "combined exact syntax fuel refused");
assert.equal(normalizeRefusal(directExact).category, "budget", "combined exact fuel budget category");
assert.equal(normalizeRefusal(exhausted).category, "budget", "serialized cumulative budget category");
exactArtifact.lease.release();

// Artifact variants: direct and serialized modes match when requested individually.
const oneDirect = runDirectCombined(score, { ttlMs: 60000 });
const oneArtifact = runDirectArtifact(score, { ttlMs: 60000 });
const oneSerialized = runSerializedArtifact(score, { ttlMs: 60000 });
assert.equal(oneDirect.ok && oneArtifact.ok && oneSerialized.ok, true, "single-mode runs succeed");
assert.deepEqual(oneDirect.resolution, oneArtifact.resolution, "single direct artifact equality");
assert.deepEqual(oneDirect.resolution, oneSerialized.resolution, "single serialized equality");
assert.deepEqual(oneDirect.parse, oneSerialized.parse, "single serialized parse equality");
oneArtifact.lease.release();

// Fixture coverage for events opt-in and self fixture bytes.
const fixtureCases = profileCases();
assert.ok(fixtureCases.length >= 6, "profile fixtures available");
const shallow = fixtureCases.find((item) => item.id === "equal-token-shallow");
const shallowArtifact = createArtifact(shallow.source, { ttlMs: 60000, includeEvents: false });
assert.equal(shallowArtifact.ok, true, "shallow fixture artifact");
assert.equal(shallowArtifact.artifact.events.length, 0, "shallow default events omitted");
assert.equal(shallowArtifact.lease.artifact, shallowArtifact.artifact, "shallow lease artifact");
shallowArtifact.lease.release();
const fixtureCheck = compareRuns(shallow.source, { ttlMs: 60000 });
assert.equal(fixtureCheck.equal, true, "shallow direct/serialized equal");
if (fixtureCheck.directArtifact.lease) fixtureCheck.directArtifact.lease.release();

console.log(JSON.stringify({
  format: "pi-simon-008c-stage-check-v1",
  cases: cases.map((item) => item.id),
  stageProgramBytes,
  stageLimitsActionPayload: stageLimits.maxActionPayloadBytes,
  self: caseResults.get("self"),
}));
