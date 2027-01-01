// Deterministic bounded single-character delimiter/separator mutations.
import { parse } from "../../../dist/src/core/parser.js";
import { DEFAULT_LIMITS } from "../../../dist/src/runtime.js";
import { pathToFileURL } from "node:url";
import { limits, parseSource } from "./engine.mjs";
const referenceLimits = { ...DEFAULT_LIMITS, ...limits };

export const mutationFormat = "pi-simon-006-mutation-v1";
export const acceptedBase = "f593eaafbc15aaf36166aa0439e9e2793f45f93f";
export const maxMutations = 600;

export const mutationSeeds = [
  { id: "functions", source: "fn add(a:num,b:num)->num {a+b}\n" },
  { id: "records", source: "fn make(a:num)->{x:num,y:num} {{x:a,y:a+1}}\n" },
  { id: "variants", source: "type Cue = Off | Flash { level:num }\nfn intensity(c:Cue)->num { match c { Off => 0, Flash { level } => level } }\n" },
  { id: "calls", source: "fn calc(x:num)->num {outer(inner(x:1), y:2)}\n" },
  { id: "module", source: 'module demo.ns version "1"\nimport local.other as m\nfn f(x:m.T)->m.T { m.id(x) }\n' },
  { id: "patterns", source: "fn pick(p:{a:num,b:num})->num {let {a,b:y}=p a+y}\n" },
];

const targetChars = new Set(["(", ")", "[", "]", "{", "}", "<", ">", ",", ":", ".", ";", "|"]);
const alternate = {
  "(": ")",
  ")": "(",
  "[": "]",
  "]": "[",
  "{": "}",
  "}": "{",
  "<": ">",
  ">": "<",
  ",": ":",
  ":": ",",
  ".": ";",
  ";": ".",
  "|": ",",
};

export function buildMutations(limit = maxMutations) {
  const out = [];
  for (const seed of mutationSeeds) {
    for (let index = 0; index < seed.source.length; index++) {
      const original = seed.source[index];
      if (!targetChars.has(original)) continue;
      const before = seed.source.slice(0, index);
      const after = seed.source.slice(index + 1);
      const variants = [
        ["delete", "", "delete"],
        ["space", " ", "replace"],
        ["swap", alternate[original], "replace"],
      ];
      for (const [kind, replacement, operation] of variants) {
        if (out.length >= limit) return out;
        out.push({
          id: `${seed.id}:${index}:${kind}`,
          order: out.length,
          seedId: seed.id,
          index,
          original,
          operation,
          replacement,
          source: before + replacement + after,
        });
      }
    }
  }
  return out;
}

export function runMutations(referenceLimitsOverride = referenceLimits, limit = maxMutations) {
  const mutations = buildMutations(limit);
  const results = mutations.map((mutation) => {
    const reference = parse(mutation.source, referenceLimitsOverride);
    const expectedAcceptance = Boolean(reference.ast) && reference.diagnostics.length === 0;
    let candidate;
    let executionError = null;
    try {
      const p = parseSource(mutation.source);
      candidate = {
        ok: p.ok,
        ...(p.ok ? {} : { code: p.code, category: p.category, problem: p.problem }),
      };
    } catch (error) {
      executionError = error instanceof Error ? error.message : String(error);
      candidate = { ok: false, error: executionError };
    }
    return {
      ...mutation,
      expectedAcceptance,
      referenceCode: reference.diagnostics[0]?.code ?? null,
      referenceSpan: reference.diagnostics[0]
        ? [reference.diagnostics[0].span.start, reference.diagnostics[0].span.end]
        : null,
      candidate,
      executionError,
      agreement: executionError === null && candidate.ok === expectedAcceptance,
    };
  });
  const counts = {
    expectedAccepted: results.filter((row) => row.expectedAcceptance).length,
    expectedRejected: results.filter((row) => !row.expectedAcceptance).length,
    agreements: results.filter((row) => row.agreement).length,
    disagreements: results.filter((row) => !row.agreement).length,
    executionErrors: results.filter((row) => row.executionError !== null).length,
  };
  return {
    format: mutationFormat,
    acceptedBase,
    seeds: mutationSeeds.map(({ id, source }) => ({ id, source })),
    maxMutations,
    generated: results.length,
    counts,
    disagreements: results.filter((row) => !row.agreement),
    results,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify(runMutations(), null, 2));
}
