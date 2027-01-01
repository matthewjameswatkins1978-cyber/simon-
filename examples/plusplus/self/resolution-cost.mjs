// Measure resolution cost on score, branches, a self-parser subset and full self.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveSource, source } from "./engine.mjs";

export const resolutionCostFormat = "pi-simon-008-resolution-cost-v1";
export const acceptedBase = "1b6b45d9dcfa364ee61f56e400f92d1a79d6b3d6";

function measure(id, text, runs) {
  const times = [];
  let result;
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    result = resolveSource(text);
    times.push(performance.now() - start);
  }
  const res = result.resolution;
  if (!result.ok || !res || !res.valid) throw Error("Resolution cost case failed: " + id);
  const sorted = [...times].sort((a, b) => a - b);
  const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return {
    id,
    bytes: Buffer.byteLength(text, "utf8"),
    runs,
    timeMs: Number(median.toFixed(2)),
    declarations: res.declarations.length,
    references: res.references.length,
    errors: res.errors.length,
    serializedBytes: Buffer.byteLength(JSON.stringify(res), "utf8"),
    fuel: res.metrics.fuelUsed,
    allocations: res.metrics.allocationsUsed,
    totals: res.totals,
  };
}

export function runResolutionCost() {
  const score = readFileSync(fileURLToPath(new URL("../score.simon", import.meta.url)), "utf8");
  const branches = readFileSync(fileURLToPath(new URL("../branches.simon", import.meta.url)), "utf8");
  const subsetEnd = source.indexOf("type ArgScan=");
  const subset = source.slice(0, subsetEnd);
  return {
    format: resolutionCostFormat,
    acceptedBase,
    node: process.version,
    cases: [
      measure("score", score, 2),
      measure("branches", branches, 2),
      measure("self-subset", subset, 2),
      measure("self", source, 1),
    ],
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const out = process.argv.indexOf("--output");
  const json = JSON.stringify(runResolutionCost(), null, 2) + "\n";
  if (out >= 0 && process.argv[out + 1]) writeFileSync(resolve(process.argv[out + 1]), json);
  else process.stdout.write(json);
}
