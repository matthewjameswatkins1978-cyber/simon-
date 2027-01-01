// Deterministic size series for parser+index scaling measurements.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSource, source } from "./engine.mjs";

export const scalingFormat = "pi-simon-007-scaling-v1";
export const acceptedBase = "bfb1fdada25ba0f64124c3474441d19ee4feea31";
export const scalingSizes = [4, 8, 16, 32];

export function repeatedSource(count) {
  const parts = [];
  for (let i = 0; i < count; i++) {
    parts.push(`fn f${i}(x:num)->num {\n  let a = x + ${i}\n  inner(a, n:${i})\n}\n`);
  }
  return parts.join("");
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function measure(id, declarations, text, repetitions) {
  const times = [];
  let result;
  for (let run = 0; run < repetitions; run++) {
    const start = performance.now();
    result = parseSource(text);
    times.push(performance.now() - start);
  }
  if (!result.ok || !result.index?.valid) {
    throw Error("Scaling case failed: " + id + " " + result.problem + " " + JSON.stringify(result.index?.errors));
  }
  const serialized = JSON.stringify(result);
  return {
    id,
    declarations,
    bytes: Buffer.byteLength(text, "utf8"),
    tokens: result.tokens.length - 1,
    events: result.events.length,
    nodes: result.index.nodeCount,
    roots: result.index.nodes.filter((node) => node.parent === -1).length,
    valid: result.index.valid,
    runs: repetitions,
    timeMs: Number(median(times).toFixed(3)),
    timeMinMs: Number(Math.min(...times).toFixed(3)),
    timeMaxMs: Number(Math.max(...times).toFixed(3)),
    fuel: result.metrics.fuelUsed,
    allocations: result.metrics.allocationsUsed,
    serializedBytes: Buffer.byteLength(serialized, "utf8"),
  };
}

export function runScaling(repetitions = 3) {
  const cases = [
    ...scalingSizes.map((count) => measure(`repeat-${count}`, count, repeatedSource(count), repetitions)),
    measure("self", 93, source, Math.min(repetitions, 2)),
  ];
  const series = cases.map((row) => ({
    id: row.id,
    bytesPerDeclaration: row.declarations ? Number((row.bytes / row.declarations).toFixed(2)) : null,
    tokensPerDeclaration: row.declarations ? Number((row.tokens / row.declarations).toFixed(2)) : null,
    nodesPerDeclaration: row.declarations ? Number((row.nodes / row.declarations).toFixed(2)) : null,
    fuelPerDeclaration: row.declarations ? Math.round(row.fuel / row.declarations) : null,
    allocationsPerDeclaration: row.declarations ? Math.round(row.allocations / row.declarations) : null,
    serializedBytesPerToken: row.tokens ? Math.round(row.serializedBytes / row.tokens) : null,
    fuelPerToken: row.tokens ? Math.round(row.fuel / row.tokens) : null,
  }));
  return {
    format: scalingFormat,
    acceptedBase,
    node: process.version,
    sizes: scalingSizes,
    cases,
    series,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const outIndex = process.argv.indexOf("--output");
  const report = runScaling();
  const json = JSON.stringify(report, null, 2) + "\n";
  if (outIndex >= 0 && process.argv[outIndex + 1]) {
    writeFileSync(resolve(process.argv[outIndex + 1]), json);
  } else {
    process.stdout.write(json);
  }
}
