// Offline PI-SIMON-008C immutable compiler-data stage driver and artifact contract.
// No production driver/parser/resolver changes, no global registry, no implicit I/O.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { checkPure, plan } from "../../../dist/src/runtime.js";
import { STD_TEXT } from "../../../dist/src/stdlib/text.js";
import {
  limits as baseLimits,
  source as parseSourceText,
  resolverSource,
} from "./engine.mjs";
import { stageHandlerSource } from "./stage-handlers.mjs";

export const STAGE_ARTIFACT_SCHEMA = "pi-simon-008c-stage-artifact-v1";
export const STAGE_ARTIFACT_SCHEMA_VERSION = 1;
export const STAGE_ARTIFACT_FORMAT = "pi-simon-008c-stage-report-v1";
export const DEFAULT_ARTIFACT_TTL_MS = 300000;

export const stageProgramSource = parseSourceText + "\n" + resolverSource + "\n" + stageHandlerSource;
export const stageProgramBytes = Buffer.byteLength(stageProgramSource, "utf8");
export const stageProgram = checkPure(stageProgramSource, { libraries: [STD_TEXT], limits: baseLimits });
if (stageProgram.status !== "valid") {
  throw Error("Stage program failed compile: " + JSON.stringify(stageProgram.diagnostics.slice(0, 3)));
}
if (stageProgramBytes > baseLimits.maxSourceBytes) {
  throw Error("Stage program exceeds local maxSourceBytes: " + stageProgramBytes + " > " + baseLimits.maxSourceBytes);
}

// The offline artifact event carries tokens/index across one plan boundary.
// This override is local to this offline stage driver only; reader/live/default
// limits (including DEFAULT_LIMITS.maxActionPayloadBytes) are unchanged.
export const stageLimits = Object.freeze({
  ...baseLimits,
  maxActionPayloadBytes: baseLimits.maxStateBytes,
});

const BUDGET_CODES = new Set([
  "FUEL_EXHAUSTED",
  "ALLOCATION_LIMIT",
  "CALL_DEPTH_EXCEEDED",
  "LIST_TOO_LONG",
  "STATE_TOO_LARGE",
  "STRING_TOO_LONG",
  "ACTION_LIMIT_EXCEEDED",
  "ACTION_PAYLOAD_TOO_LARGE",
  "INPUT_TOO_DEEP",
]);

export class StageArtifactError extends Error {
  constructor(code, message) {
    super(code + ": " + message);
    this.name = "StageArtifactError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new StageArtifactError(code, message);
}

function deepFreeze(value, verifyOnly = false) {
  if (value === null || typeof value !== "object") return value;
  const stack = [value];
  const seen = new Set();
  while (stack.length > 0) {
    const current = stack.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    if (!Object.isFrozen(current)) {
      if (verifyOnly) fail("INVALID_ARTIFACT", "use deserializeArtifact for mutable imported data");
      Object.freeze(current);
    }
    if (Array.isArray(current)) {
      for (const item of current) if (item !== null && typeof item === "object") stack.push(item);
    } else {
      for (const key of Object.keys(current)) {
        const child = current[key];
        if (child !== null && typeof child === "object") stack.push(child);
      }
    }
  }
  return value;
}

export function createCumulativeBudget(overrides = {}) {
  return {
    limits: { ...stageLimits, ...overrides },
    calls: 0,
    fuelUsed: 0,
    allocationsUsed: 0,
    maxCallDepthReached: 0,
    actionCount: 0,
  };
}

export function cumulativeSnapshot(budget) {
  return {
    calls: budget.calls,
    fuelUsed: budget.fuelUsed,
    allocationsUsed: budget.allocationsUsed,
    maxCallDepthReached: budget.maxCallDepthReached,
    actionCount: budget.actionCount,
    fuelLimit: budget.limits.maxFuel,
    allocationsLimit: budget.limits.maxAllocations,
  };
}

function recordMetrics(budget, metrics) {
  if (!metrics) return;
  budget.calls += 1;
  budget.fuelUsed += Number(metrics.fuelUsed) || 0;
  budget.allocationsUsed += Number(metrics.allocationsUsed) || 0;
  budget.maxCallDepthReached = Math.max(budget.maxCallDepthReached, Number(metrics.maxCallDepthReached) || 0);
  budget.actionCount += Number(metrics.actionCount) || 0;
}

function remainingLimits(budget) {
  return {
    ...budget.limits,
    maxFuel: Math.max(0, budget.limits.maxFuel - budget.fuelUsed),
    maxAllocations: Math.max(0, budget.limits.maxAllocations - budget.allocationsUsed),
  };
}

function refusal(code, category, message, metrics = null, cumulative = null) {
  return { ok: false, refusal: { code, category, message, metrics, cumulative } };
}

function callStage(handler, event, budget) {
  if (budget.limits.maxFuel - budget.fuelUsed <= 0 || budget.limits.maxAllocations - budget.allocationsUsed <= 0) {
    return refusal(
      "CUMULATIVE_BUDGET_EXHAUSTED",
      "budget",
      "Cumulative local budget exhausted before " + handler,
      null,
      cumulativeSnapshot(budget),
    );
  }
  let p;
  try {
    p = plan(stageProgram, handler, event, null, remainingLimits(budget));
  } catch (error) {
    return refusal(
      "INTERNAL_ERROR",
      "internal",
      error instanceof Error ? error.message : String(error),
      null,
      cumulativeSnapshot(budget),
    );
  }
  recordMetrics(budget, p.metrics);
  if (!p.ok) {
    const code = typeof p.error?.code === "string" && p.error.code ? p.error.code : "PLAN_REFUSED";
    const message = typeof p.error?.message === "string" && p.error.message ? p.error.message : code;
    return refusal(code, BUDGET_CODES.has(code) ? "budget" : "internal", message, p.metrics, cumulativeSnapshot(budget));
  }
  if (p.actions.length) {
    return refusal("INTERNAL_ERROR", "internal", "Unexpected action from " + handler, p.metrics, cumulativeSnapshot(budget));
  }
  return {
    ok: true,
    state: p.state,
    metrics: p.metrics,
    cumulative: cumulativeSnapshot(budget),
  };
}

function parseProjection(parse) {
  return {
    ok: Boolean(parse.ok),
    problem: parse.problem,
    offset: parse.offset,
    diagnostic: {
      code: parse.diagnostic.code,
      category: parse.diagnostic.category,
      start: parse.diagnostic.start,
      end: parse.diagnostic.end,
      expected: parse.diagnostic.expected,
      actual: parse.diagnostic.actual,
      message: parse.diagnostic.message,
    },
  };
}

export function projectResolution(b) {
  return {
    scopes: (b.scopes ?? []).map((x) => ({
      id: x.id, parent: x.pa, kind: x.ki, owner: x.ow,
      start: x.s, end: x.e, startToken: x.ts, endToken: x.te,
    })),
    declarations: (b.decls ?? []).map((x) => ({
      id: x.id, name: x.nm, kind: x.ki, scope: x.sc, node: x.no,
      exported: x.ex, duplicate: x.du,
      start: x.s, end: x.e, startToken: x.ts, endToken: x.te, nameStart: x.ns, nameEnd: x.ne,
    })),
    references: (b.refs ?? []).map((x) => ({
      id: x.id, name: x.nm, role: x.ro, category: x.ca, scope: x.sc, target: x.ta,
      start: x.s, end: x.e, startToken: x.ts, endToken: x.te, reason: x.rs,
    })),
    errors: (b.errs ?? []).map((x) => ({
      id: x.id, code: x.cd, name: x.nm, message: x.ms,
      start: x.s, end: x.e, startToken: x.ts, endToken: x.te,
    })),
    totals: {
      references: b.to.refs, resolved: b.to.res, deferred: b.to.def, error: b.to.err,
      builtin: b.to.bi, constructor: b.to.co, typeRefs: b.to.ty, fieldLabels: b.to.fl,
      namedArgLabels: b.to.na,
    },
    valid: Boolean(b.va),
  };
}

function checkArtifactShape(artifact) {
  if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
    fail("INVALID_ARTIFACT", "artifact must be an object");
  }
  if (artifact.schema !== STAGE_ARTIFACT_SCHEMA || artifact.schemaVersion !== STAGE_ARTIFACT_SCHEMA_VERSION) {
    fail("INCOMPATIBLE_SCHEMA", "artifact schema/version is incompatible");
  }
  if (typeof artifact.source !== "string") fail("INVALID_ARTIFACT", "artifact source must be text");
  if (!Array.isArray(artifact.tokens)) fail("INVALID_ARTIFACT", "artifact tokens must be a list");
  if (!Array.isArray(artifact.events)) fail("INVALID_ARTIFACT", "artifact events must be a list");
  if (!artifact.index || typeof artifact.index !== "object" || !Array.isArray(artifact.index.nodes)) {
    fail("INVALID_ARTIFACT", "artifact index must be an index object");
  }
  if (!artifact.parse || typeof artifact.parse !== "object" || !artifact.parse.diagnostic) {
    fail("INVALID_ARTIFACT", "artifact parse metadata is missing");
  }
  const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (!record(artifact.parse.diagnostic) || typeof artifact.eventsIncluded !== "boolean" ||
      (!artifact.eventsIncluded && artifact.events.length) || !Array.isArray(artifact.index.errors)) {
    fail("INVALID_ARTIFACT", "invalid diagnostic, events or index metadata");
  }
  for (const list of [artifact.tokens, artifact.events, artifact.index.nodes]) {
    for (const entry of list) {
      if (!record(entry)) fail("INVALID_ARTIFACT", "invalid syntax record");
    }
  }
  if (!Number.isSafeInteger(artifact.createdAt) || artifact.createdAt < 0 ||
      !Number.isSafeInteger(artifact.expiresAt) || artifact.expiresAt <= artifact.createdAt) {
    fail("INVALID_ARTIFACT", "artifact lifetime metadata is invalid");
  }
}

export function computeRevision(data) {
  const hash = createHash("sha256");
  hash.update("pi-simon-008c-stage-artifact-v1\n");
  hash.update(JSON.stringify([
    data.schema,
    data.schemaVersion,
    data.createdAt,
    data.expiresAt,
    data.eventsIncluded,
    data.source.length,
    data.tokens.length,
    data.events.length,
    data.index.valid,
    data.index.root,
    data.index.nodeCount,
    data.index.tokenCount,
  ]));
  hash.update("\n");
  hash.update(JSON.stringify(data.source));
  hash.update("\n");
  for (const token of data.tokens) {
    hash.update(JSON.stringify([
      token.kind, token.raw, token.value, token.start, token.end, token.line,
      token.reason, token.errorStart, token.errorEnd,
    ]));
    hash.update("\n");
  }
  for (const event of data.events) {
    hash.update(JSON.stringify([event.name, event.index]));
    hash.update("\n");
  }
  hash.update(JSON.stringify([
    data.index.errors, data.parse.ok, data.parse.problem, data.parse.offset,
    data.parse.diagnostic.code, data.parse.diagnostic.category, data.parse.diagnostic.start,
    data.parse.diagnostic.end, data.parse.diagnostic.expected, data.parse.diagnostic.actual,
    data.parse.diagnostic.message,
  ]));
  hash.update("\n");
  for (const node of data.index.nodes) {
    hash.update(JSON.stringify([
      node.id, node.kind, node.parent, node.order, node.childOrder, node.depth,
      node.startToken, node.endToken, node.tokenStart, node.tokenEnd,
      node.start, node.end, node.nameStart, node.nameEnd,
    ]));
    hash.update("\n");
  }
  return "sha256:" + hash.digest("hex");
}

function validateArtifact(artifact, now) {
  if (!Number.isSafeInteger(now) || now < 0) fail("INVALID_OPTIONS", "invalid clock");
  checkArtifactShape(artifact);
  if (now < artifact.createdAt) fail("ARTIFACT_NOT_YET_VALID", "artifact lifetime has not started");
  if (now >= artifact.expiresAt) fail("ARTIFACT_EXPIRED", "artifact lifetime has expired");
  const revision = computeRevision(artifact);
  if (artifact.revision !== revision) fail("REVISION_MISMATCH", "artifact revision does not match its data");
  return artifact;
}

export function createArtifactLease(artifact) {
  let current = artifact;
  let released = false;
  return Object.freeze({
    get artifact() { return current; },
    get released() { return released; },
    release() {
      if (!released) {
        released = true;
        current = null;
      }
      return released;
    },
  });
}

function unwrapArtifact(input) {
  if (input && typeof input === "object" && typeof input.released === "boolean" && "artifact" in input) {
    if (input.released) fail("ARTIFACT_RELEASED", "artifact lease has been released");
    if (!input.artifact) fail("INVALID_ARTIFACT", "artifact lease has no artifact");
    return input.artifact;
  }
  return input;
}

export function createArtifact(source, options = {}) {
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_ARTIFACT_TTL_MS;
  if (!Number.isSafeInteger(now) || now < 0) fail("INVALID_OPTIONS", "now must be a non-negative safe integer");
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || !Number.isSafeInteger(now + ttlMs)) fail("INVALID_OPTIONS", "ttlMs must be positive and yield a safe expiry");
  const includeEvents = Boolean(options.includeEvents);
  const budget = options.budget ?? createCumulativeBudget(options.limits);
  const call = callStage("stage_syntax", { source, include_events: includeEvents }, budget);
  if (!call.ok) return call;
  const s = call.state;
  const data = {
    schema: STAGE_ARTIFACT_SCHEMA,
    schemaVersion: STAGE_ARTIFACT_SCHEMA_VERSION,
    eventsIncluded: includeEvents,
    source,
    tokens: s.tokens,
    events: s.events,
    index: s.index,
    parse: parseProjection(s),
    createdAt: now,
    expiresAt: now + ttlMs,
  };
  data.revision = computeRevision(data);
  deepFreeze(data);
  const lease = createArtifactLease(data);
  return {
    ok: true,
    artifact: data,
    lease,
    metrics: call.metrics,
    cumulative: call.cumulative,
    copies: {
      planCalls: 1,
      artifactExports: 1,
      artifactImports: 0,
      jsonSerializations: 0,
      jsonParses: 0,
      tokenCopies: data.tokens.length,
      nodeCopies: data.index.nodes.length,
      eventCopies: includeEvents ? data.events.length : 0,
      serializedBytes: 0,
    },
  };
}

export function serializeArtifact(artifact, options = {}) {
  const now = options.now ?? Date.now();
  validateArtifact(artifact, now);
  return JSON.stringify(artifact);
}

export function deserializeArtifact(json, options = {}) {
  const now = options.now ?? Date.now();
  if (typeof json !== "string") fail("INVALID_ARTIFACT_JSON", "serialized artifact must be text");
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    fail("INVALID_ARTIFACT_JSON", "serialized artifact is not valid JSON");
  }
  validateArtifact(parsed, now);
  deepFreeze(parsed);
  return parsed;
}

export function resolveArtifact(input, options = {}) {
  const now = options.now ?? Date.now();
  let artifact;
  try {
    artifact = unwrapArtifact(input);
    validateArtifact(artifact, now);
    deepFreeze(artifact, true);
  } catch (error) {
    if (error instanceof StageArtifactError) {
      return { ok: false, refusal: { code: error.code, category: "contract", message: error.message, metrics: null, cumulative: null } };
    }
    throw error;
  }
  const budget = options.budget ?? createCumulativeBudget(options.limits);
  const call = callStage("stage_resolve", {
    source: artifact.source,
    tokens: artifact.tokens,
    index: artifact.index,
  }, budget);
  if (!call.ok) return call;
  return {
    ok: true,
    artifact,
    resolution: projectResolution(call.state),
    metrics: call.metrics,
    cumulative: call.cumulative,
    copies: {
      planCalls: 1,
      artifactExports: 0,
      artifactImports: 1,
      jsonSerializations: 0,
      jsonParses: 0,
      tokenCopies: artifact.tokens.length,
      nodeCopies: artifact.index.nodes.length,
      eventCopies: 0,
      serializedBytes: 0,
    },
  };
}

export function runDirectCombined(source, options = {}) {
  const budget = options.budget ?? createCumulativeBudget(options.limits);
  const call = callStage("stage_combined", { source }, budget);
  if (!call.ok) return { ...call, mode: "direct-combined" };
  const s = call.state;
  return {
    ok: true,
    mode: "direct-combined",
    parse: parseProjection(s),
    resolution: projectResolution(s.resolution),
    metrics: call.metrics,
    cumulative: call.cumulative,
    copies: {
      planCalls: 1,
      artifactExports: 0,
      artifactImports: 0,
      jsonSerializations: 0,
      jsonParses: 0,
      tokenCopies: 0,
      nodeCopies: 0,
      eventCopies: 0,
      serializedBytes: 0,
    },
  };
}

function addCopies(a, b) {
  const out = {};
  for (const key of Object.keys(a)) out[key] = (a[key] ?? 0) + (b[key] ?? 0);
  return out;
}

export function runDirectArtifact(source, options = {}) {
  const budget = options.budget ?? createCumulativeBudget(options.limits);
  const created = createArtifact(source, { ...options, budget });
  if (!created.ok) return { ...created, mode: "direct-artifact" };
  const resolved = resolveArtifact(created.lease, { ...options, budget });
  if (!resolved.ok) return { ...resolved, mode: "direct-artifact", cumulative: resolved.cumulative ?? created.cumulative };
  return {
    ok: true,
    mode: "direct-artifact",
    parse: created.artifact.parse,
    resolution: resolved.resolution,
    metrics: resolved.metrics,
    cumulative: resolved.cumulative,
    artifact: created.artifact,
    lease: created.lease,
    copies: addCopies(created.copies, resolved.copies),
  };
}

export function runSerializedArtifact(source, options = {}) {
  const budget = options.budget ?? createCumulativeBudget(options.limits);
  const created = createArtifact(source, { ...options, budget });
  if (!created.ok) return { ...created, mode: "serialized" };
  let json;
  let artifact;
  try {
    json = serializeArtifact(created.artifact, options);
    artifact = deserializeArtifact(json, options);
  } catch (error) {
    if (error instanceof StageArtifactError) {
      return {
        ok: false,
        mode: "serialized",
        refusal: { code: error.code, category: "contract", message: error.message, metrics: null, cumulative: created.cumulative },
        cumulative: created.cumulative,
      };
    }
    throw error;
  }
  const resolved = resolveArtifact(artifact, { ...options, budget });
  if (!resolved.ok) return { ...resolved, mode: "serialized", cumulative: resolved.cumulative ?? created.cumulative };
  const serializedBytes = Buffer.byteLength(json, "utf8");
  const copies = addCopies(created.copies, resolved.copies);
  copies.jsonSerializations = 1;
  copies.jsonParses = 1;
  copies.serializedBytes = serializedBytes;
  copies.tokenCopies += artifact.tokens.length;
  copies.nodeCopies += artifact.index.nodes.length;
  copies.eventCopies += artifact.eventsIncluded ? artifact.events.length : 0;
  return {
    ok: true,
    mode: "serialized",
    parse: artifact.parse,
    resolution: resolved.resolution,
    metrics: resolved.metrics,
    cumulative: resolved.cumulative,
    artifact,
    serializedBytes,
    copies,
  };
}

export function normalizeRefusal(run) {
  if (!run || run.ok) return null;
  return {
    code: run.refusal?.code ?? "UNKNOWN",
    category: run.refusal?.category ?? "unknown",
    message: run.refusal?.message ?? "",
  };
}

export function compareRuns(source, options = {}) {
  const budgetFactory = options.budgetFactory ?? (() => createCumulativeBudget(options.limits));
  const directCombined = runDirectCombined(source, { ...options, budget: budgetFactory() });
  const directArtifact = runDirectArtifact(source, { ...options, budget: budgetFactory() });
  const serialized = runSerializedArtifact(source, { ...options, budget: budgetFactory() });
  const allOk = directCombined.ok && directArtifact.ok && serialized.ok;
  let equal = false;
  let equalDetails = null;
  if (allOk) {
    const parseEqual = isDeepStrictEqual(directCombined.parse, directArtifact.parse) &&
      isDeepStrictEqual(directCombined.parse, serialized.parse);
    const resolutionEqual = isDeepStrictEqual(directCombined.resolution, directArtifact.resolution) &&
      isDeepStrictEqual(directCombined.resolution, serialized.resolution);
    equal = parseEqual && resolutionEqual;
    equalDetails = { parseEqual, resolutionEqual };
  } else if (!directCombined.ok && !directArtifact.ok && !serialized.ok) {
    const a = normalizeRefusal(directCombined);
    const b = normalizeRefusal(directArtifact);
    const c = normalizeRefusal(serialized);
    equal = a.code === b.code && a.code === c.code && a.category === b.category && a.category === c.category;
    equalDetails = { refusalEqual: equal, refusals: { directCombined: a, directArtifact: b, serialized: c } };
  }
  return {
    ok: allOk,
    equal,
    equalDetails,
    directCombined,
    directArtifact,
    serialized,
  };
}
