// This driver loads the bootstrap programme and passes only raw text to its handler.
import { checkPure, plan } from "../../../dist/src/runtime.js";
import { STD_TEXT } from "../../../dist/src/stdlib/text.js";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const limits = Object.freeze({
  maxSourceBytes: 73728,
  maxStringLength: 73728,
  maxListLength: 400000,
  maxAstNodes: 18000,
  maxFuel: 150000000,
  maxStateBytes: 12000000,
  maxAllocations: 5000000,
  maxNesting: 64,
});
export const read = (name) =>
  readFileSync(new URL(name, import.meta.url), "utf8");
export const source = read("parse.simon");
export const resolverSource = read("resolver.simon");
const bootstrapSource = source + "\n" + resolverSource;
const program = checkPure(bootstrapSource, { libraries: [STD_TEXT], limits });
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
  const result = { ...s, ...d, diagnostic: d, metrics: p.metrics };
  let cachedResolution = null;
  Object.defineProperty(result, "resolution", {
    enumerable: true,
    configurable: true,
    get() {
      if (cachedResolution === null) cachedResolution = resolveText(text, overrideLimits);
      return cachedResolution;
    },
  });
  return result;
}
function emptyResolution(message = "", code = "") {
  const totals = { references: 0, resolved: 0, deferred: 0, error: 0, builtin: 0, constructor: 0, typeRefs: 0, fieldLabels: 0, namedArgLabels: 0 };
  const errors = code ? [{ id: 0, code, name: "", message, start: 0, end: 0, startToken: 0, endToken: 0 }] : [];
  return { scopes: [], declarations: [], references: [], errors, totals, valid: false };
}
function projectResolution(b) {
  return {
    scopes: (b.scopes ?? []).map((x) => ({ id: x.id, parent: x.pa, kind: x.ki, owner: x.ow, start: x.s, end: x.e, startToken: x.ts, endToken: x.te })),
    declarations: (b.decls ?? []).map((x) => ({ id: x.id, name: x.nm, kind: x.ki, scope: x.sc, node: x.no, exported: x.ex, duplicate: x.du, start: x.s, end: x.e, startToken: x.ts, endToken: x.te, nameStart: x.ns, nameEnd: x.ne })),
    references: (b.refs ?? []).map((x) => ({ id: x.id, name: x.nm, role: x.ro, category: x.ca, scope: x.sc, target: x.ta, start: x.s, end: x.e, startToken: x.ts, endToken: x.te, reason: x.rs })),
    errors: (b.errs ?? []).map((x) => ({ id: x.id, code: x.cd, name: x.nm, message: x.ms, start: x.s, end: x.e, startToken: x.ts, endToken: x.te })),
    totals: {
      references: b.to.refs, resolved: b.to.res, deferred: b.to.def, error: b.to.err, builtin: b.to.bi,
      constructor: b.to.co, typeRefs: b.to.ty, fieldLabels: b.to.fl, namedArgLabels: b.to.na,
    },
    valid: Boolean(b.va),
  };
}
function resolveText(text, overrideLimits) {
  let p;
  try {
    p = plan(program, "resolve", { source: text }, null, overrideLimits);
  } catch (err) {
    return emptyResolution(err instanceof Error ? err.message : String(err), "INTERNAL_ERROR");
  }
  if (!p.ok) {
    const err = p.error ?? {};
    const code = typeof err.code === "string" && err.code ? err.code : "RESOLVE_REFUSED";
    return emptyResolution(typeof err.message === "string" ? err.message : code, code);
  }
  if (p.actions.length) return emptyResolution("Unexpected action from resolver", "INTERNAL_ERROR");
  const b = p.state;
  if (!b || !Array.isArray(b.scopes) || !Array.isArray(b.decls) || !Array.isArray(b.refs) || !Array.isArray(b.errs) || !b.to) {
    return emptyResolution("Unstructured resolver result", "INTERNAL_ERROR");
  }
  return { ...projectResolution(b), metrics: p.metrics };
}
export function resolveSource(text, overrideLimits) {
  const result = parseSource(text, overrideLimits);
  const resolution = result.resolution;
  return { ...result, resolution };
}
export function definitionAt(result, offset) {
  const res = result.resolution;
  const refs = res?.references ?? [];
  // Record shorthand shares one span between a field label and its value use.
  const covers = (r) => r.start <= offset && offset < r.end;
  const reference = refs.find((r) => r.role !== "field-label" && covers(r))
    ?? refs.find(covers) ?? null;
  const declaration = reference && reference.category === "resolved" && reference.target >= 0
    ? (res.declarations.find((d) => d.id === reference.target) ?? null)
    : null;
  return { reference, declaration };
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
export function offsetPosition(text, offset) {
  const source = String(text ?? "");
  const at = Math.max(0, Math.min(Number.isSafeInteger(offset) ? offset : 0, source.length));
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < at; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: at - lineStart + 1 };
}
function indexNodes(resultOrIndex) {
  const index = resultOrIndex && resultOrIndex.index && Array.isArray(resultOrIndex.index.nodes)
    ? resultOrIndex.index
    : resultOrIndex;
  return index && Array.isArray(index.nodes) ? index.nodes : [];
}
function nodeName(node, source, nodes) {
  // In preorder the first child spans the entire dotted identifier.
  const child = nodes[node.id + 1];
  if (child?.parent === node.id &&
      ((node.kind === "Module" && child.kind === "ModuleName") ||
       (node.kind === "Import" && child.kind === "ImportId"))) {
    return source.slice(child.start, child.end);
  }
  return node.nameStart >= 0 ? source.slice(node.nameStart, node.nameEnd) : "";
}
function nodeView(node, source, nodes) {
  const position = offsetPosition(source, node.start);
  return {
    ...node,
    name: nodeName(node, source, nodes),
    span: [node.start, node.end],
    line: position.line,
    column: position.column,
  };
}
export function outline(resultOrIndex, source) {
  const text = String(source ?? "");
  const nodes = indexNodes(resultOrIndex);
  const selected = new Set(["Module", "Import", "Alias", "Variant", "Constructor", "Function", "Handler"]);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const entries = [];
  for (const node of nodes) {
    if (!selected.has(node.kind)) continue;
    let depth = 0;
    let ancestor = node.parent;
    while (ancestor >= 0 && byId.has(ancestor)) {
      const parent = byId.get(ancestor);
      if (selected.has(parent.kind)) depth++;
      ancestor = parent.parent;
    }
    const parent = node.parent >= 0 ? byId.get(node.parent) : null;
    entries.push({
      id: node.id,
      kind: node.kind,
      name: nodeName(node, text, nodes),
      exported: parent?.kind === "Export",
      start: node.start,
      end: node.end,
      span: [node.start, node.end],
      startToken: node.startToken,
      endToken: node.endToken,
      depth,
      ...offsetPosition(text, node.start),
    });
  }
  return entries;
}
export function formatOutline(resultOrIndex, source) {
  return outline(resultOrIndex, source)
    .map((entry) => {
      const prefix = entry.exported ? "export " : "";
      return `${'  '.repeat(entry.depth)}${prefix}${entry.kind} ${entry.name} [${entry.start}..${entry.end}) ${entry.line}:${entry.column}`;
    })
    .join("\n");
}
export function lookup(resultOrIndex, source, offset) {
  const text = String(source ?? "");
  const nodes = indexNodes(resultOrIndex);
  const inRange = Number.isInteger(offset) && offset >= 0 && offset <= text.length;
  const at = inRange ? offset : text.length;
  const chain = inRange
    ? nodes.filter((node) => node.start <= at && at < node.end).map((node) => nodeView(node, text, nodes))
    : [];
  const nearest = (kinds) => {
    for (let i = chain.length - 1; i >= 0; i--) {
      if (kinds.has(chain[i].kind)) return chain[i];
    }
    return null;
  };
  return {
    offset,
    inRange,
    position: offsetPosition(text, at),
    chain,
    binding: nearest(new Set(["Binding"])),
    function: nearest(new Set(["Function", "Handler"])),
    handler: nearest(new Set(["Handler"])),
    declaration: nearest(new Set(["Alias", "Variant", "Function", "Handler", "Export"])),
  };
}
export function formatLookup(resultOrIndex, source, offset) {
  const found = lookup(resultOrIndex, source, offset);
  const line = (node) =>
    node ? `${node.kind}${node.name ? " " + node.name : ""} [${node.start}..${node.end}) #${node.id}` : "none";
  return [
    `offset ${found.offset} line ${found.position.line}:${found.position.column}`,
    `binding: ${line(found.binding)}`,
    `function: ${line(found.function)}`,
    `declaration: ${line(found.declaration)}`,
    `chain: ${found.chain.length ? found.chain.map(line).join(" > ") : "none"}`,
  ].join("\n");
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const args = process.argv.slice(2);
  const machine = args.includes("--tree") || args.includes("--json");
  const outlineMode = args.includes("--outline");
  const atFlags = ["--at", "--lookup", "--position"];
  let at = null;
  let valueFlag = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const equals = atFlags.find((flag) => arg.startsWith(flag + "="));
    if (equals) at = Number(arg.slice(equals.length + 1));
    else if (atFlags.includes(arg)) {
      at = Number(args[i + 1]);
      valueFlag = true;
    }
  }
  const file = args.find((a, i) => !a.startsWith("--") && !(valueFlag && i > 0 && atFlags.includes(args[i - 1])));
  const text = file ? readFileSync(file, "utf8") : source;
  const result = parseSource(text);
  if (machine) console.log(JSON.stringify(result));
  else if (result.ok) {
    if (outlineMode) {
      const rendered = formatOutline(result, text);
      if (rendered) console.log(rendered);
    } else if (at !== null && Number.isFinite(at)) {
      console.log(formatLookup(result, text, at));
    } else {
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
    }
  } else {
    console.error(formatDiagnostic(result, text, file ?? "parse.simon"));
  }
  if (!result.ok) process.exitCode = 1;
}
