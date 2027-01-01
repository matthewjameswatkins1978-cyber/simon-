// This driver loads the bootstrap programme and passes only raw text to its handler.
import { checkPure, plan } from "../../../dist/src/runtime.js";
import { STD_TEXT } from "../../../dist/src/stdlib/text.js";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const limits = Object.freeze({
  maxSourceBytes: 34816,
  maxStringLength: 34816,
  maxListLength: 400000,
  maxAstNodes: 12000,
  maxFuel: 70000000,
  maxStateBytes: 8000000,
  maxAllocations: 1500000,
  maxNesting: 64,
});
export const read = (name) =>
  readFileSync(new URL(name, import.meta.url), "utf8");
export const source = read("parse.simon");
const program = checkPure(source, { libraries: [STD_TEXT], limits });
if (program.status !== "valid")
  throw Error(JSON.stringify(program.diagnostics.slice(0, 3)));
const budgetCodes = new Set([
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
const zeroMetrics = () => ({
  fuelUsed: 0,
  fuelLimit: limits.maxFuel,
  allocationsUsed: 0,
  allocationsLimit: limits.maxAllocations,
  maxCallDepthReached: 0,
  actionCount: 0,
});
function driverFailure(code, category, expected, actual, message, metrics) {
  const diagnostic = { code, category, start: 0, end: 0, expected, actual, message };
  return {
    tokens: [],
    events: [],
    ok: false,
    problem: code,
    offset: 0,
    ...diagnostic,
    diagnostic,
    metrics,
  };
}
export function parseSource(text, overrideLimits) {
  let p;
  try {
    p = plan(program, "parse", { source: text }, null, overrideLimits);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return driverFailure(
      "INTERNAL_ERROR",
      "internal",
      "parser evaluation result",
      err instanceof Error ? err.name : "exception",
      "Internal parser driver error: " + detail,
      zeroMetrics(),
    );
  }
  if (!p.ok) {
    const err = p.error ?? {};
    const code = typeof err.code === "string" && err.code ? err.code : "PLAN_REFUSED";
    const message = typeof err.message === "string" && err.message ? err.message : code;
    const category = budgetCodes.has(code) ? "budget" : "internal";
    return driverFailure(
      code,
      category,
      category === "budget" ? "available budget" : "successful parse evaluation",
      code,
      message,
      p.metrics ?? zeroMetrics(),
    );
  }
  if (p.actions.length) {
    return driverFailure(
      "INTERNAL_ERROR",
      "internal",
      "pure parse evaluation",
      "unexpected action",
      "Parser driver refused unexpected actions",
      p.metrics,
    );
  }
  const s = p.state;
  const d = s && typeof s === "object" ? s.diagnostic : null;
  if (!d || typeof d !== "object" || typeof d.code !== "string" || typeof d.category !== "string") {
    return driverFailure(
      "INTERNAL_ERROR",
      "internal",
      "structured parser result",
      "missing diagnostic",
      "Parser driver received an unstructured result",
      p.metrics,
    );
  }
  return { ...s, ...d, diagnostic: d, metrics: p.metrics };
}
export function formatDiagnostic(result, text, name = "parse.simon") {
  if (result.ok) return "";
  const d = result.diagnostic ?? result;
  const source = String(text ?? "");
  const start = Math.max(0, Math.min(Number.isSafeInteger(d.start) ? d.start : 0, source.length));
  const requestedEnd = Number.isSafeInteger(d.end) ? d.end : start;
  const end = Math.max(start, Math.min(requestedEnd, source.length));
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < start; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  let lineEnd = source.indexOf("\n", lineStart);
  if (lineEnd < 0) lineEnd = source.length;
  if (lineEnd > lineStart && source.charCodeAt(lineEnd - 1) === 13) lineEnd--;
  const lineText = source.slice(lineStart, lineEnd);
  const column = start - lineStart + 1;
  const prefix = source.slice(lineStart, start).replace(/[^\t]/g, " ");
  const width = Math.max(1, Math.min(end, lineEnd) - Math.min(start, lineEnd));
  const category = d.category || "internal";
  const code = d.code || "ERROR";
  const message = d.message || code;
  return [
    `${name}:${line}:${column}: ${category} ${code}: ${message}`,
    lineText,
    prefix + "^".repeat(width),
  ].join("\n");
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const args = process.argv.slice(2);
  const machine = args.includes("--tree") || args.includes("--json");
  const file = args.find((a) => !a.startsWith("--"));
  const text = file ? readFileSync(file, "utf8") : source;
  const result = parseSource(text);
  if (machine) console.log(JSON.stringify(result));
  else if (result.ok) {
    const declarations = result.events.filter((e) =>
      ["Alias", "Variant", "Function", "Handler"].includes(e.name),
    );
    console.log(
      declarations
        .map((e) => e.name + " " + result.tokens[e.index + 1].raw)
        .join("\n"),
    );
    console.log(
      result.tokens.length - 1,
      "tokens,",
      declarations.length,
      "declarations,",
      result.metrics.fuelUsed,
      "fuel",
    );
  } else {
    console.error(formatDiagnostic(result, text, file ?? "parse.simon"));
  }
  if (!result.ok) process.exitCode = 1;
}
