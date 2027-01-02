// Offline PI-SIMON-008D measurement child: one cold plan() call followed by
// optional warmup and measured calls in the same fresh process.
import { plan } from "../../../dist/src/runtime.js";
import {
  collectionProgram,
  collectionLimits,
  handlerForStrategy,
} from "./collection-program.mjs";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const handler = handlerForStrategy(input.strategy, input.mode);
const event = { mode: input.mode, ops: input.ops, detail: Boolean(input.detail) };
const limits = collectionLimits;

function callOnce() {
  const start = performance.now();
  let p;
  try {
    p = plan(collectionProgram, handler, event, null, limits);
  } catch (error) {
    return {
      ms: performance.now() - start,
      ok: false,
      exception: error instanceof Error ? error.message : String(error),
      refusal: { code: "INTERNAL_ERROR", category: "internal", message: error instanceof Error ? error.message : String(error) },
      state: null,
      metrics: null,
    };
  }
  const ms = performance.now() - start;
  if (!p.ok) {
    const err = p.error ?? {};
    return {
      ms,
      ok: false,
      exception: null,
      refusal: {
        code: typeof err.code === "string" && err.code ? err.code : "PLAN_REFUSED",
        category: "budget",
        message: typeof err.message === "string" && err.message ? err.message : String(err.code ?? "PLAN_REFUSED"),
      },
      state: null,
      metrics: p.metrics ?? null,
    };
  }
  return {
    ms,
    ok: true,
    exception: null,
    refusal: null,
    state: p.state,
    metrics: p.metrics,
  };
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const round = (n) => (n === null || n === undefined ? null : Number(n.toFixed(3)));

const cold = callOnce();
const warmSamples = [];
let lastWarm = null;
if (cold.ok) {
  for (let i = 0; i < (input.warmups ?? 0); i++) callOnce();
  for (let i = 0; i < (input.runs ?? 0); i++) {
    const r = callOnce();
    warmSamples.push(r.ms);
    lastWarm = r;
  }
}
const warmMs = warmSamples.map(round);
const metrics = (lastWarm ?? cold).metrics;
const state = (lastWarm ?? cold).state;
const result = {
  ok: cold.ok,
  refusal: cold.refusal ?? (state && state.ok === false ? { code: state.reason, category: "collection", message: state.reason } : null),
  state: state
    ? {
        ok: state.ok,
        reason: state.reason,
        size: state.size,
        top: state.top,
        copied: state.copied,
        checksum: state.checksum,
        items: state.items,
        oldItems: state.oldItems,
        newItems: state.newItems,
        oldSum: state.oldSum,
        newSum: state.newSum,
      }
    : null,
  coldMs: round(cold.ms),
  warmSamplesMs: warmMs,
  warmMedianMs: round(median(warmMs)),
  warmMinMs: warmMs.length ? round(Math.min(...warmMs)) : null,
  warmMaxMs: warmMs.length ? round(Math.max(...warmMs)) : null,
  metrics: metrics
    ? {
        fuelUsed: metrics.fuelUsed,
        allocationsUsed: metrics.allocationsUsed,
        maxCallDepthReached: metrics.maxCallDepthReached,
        actionCount: metrics.actionCount,
        fuelLimit: metrics.fuelLimit,
        allocationsLimit: metrics.allocationsLimit,
      }
    : null,
  exception: cold.exception,
};
process.stdout.write(JSON.stringify(result));
