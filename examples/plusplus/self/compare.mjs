// Machine-readable per-path reference/candidate comparison for tracked examples.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../../../dist/src/core/parser.js";
import { DEFAULT_LIMITS } from "../../../dist/src/runtime.js";
import { limits, parseSource } from "./engine.mjs";

export const comparisonFormat = "pi-simon-006-comparison-v1";
export const acceptedBase = "f593eaafbc15aaf36166aa0439e9e2793f45f93f";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export function classifyExample(id) {
  if (id.startsWith("examples/baby/connect/recipes/") || id.startsWith("examples/baby/maths/recipes/")) {
    return {
      role: "baby-recipe",
      nonStandalone: true,
      reason: "REPL recipe snippet with top-level let/expression, not a standalone kernel programme",
    };
  }
  if (/^examples\/generative\/(?:bells|garden|orbit|tide)\.simon$/.test(id)) {
    return {
      role: "repl-sketch",
      nonStandalone: true,
      reason: "REPL sketch with top-level expression/let, not a standalone kernel programme",
    };
  }
  if (id === "examples/w6_hole_incomplete.simon") {
    return {
      role: "incomplete-hole",
      nonStandalone: false,
      reason: "syntax-valid standalone input containing a typed hole",
    };
  }
  if (
    /^examples\/(?:modules|ergonomics|language)\/(?:geom_shapes|music_rhythm|ergonomic_lib|shapes_lib)\.simon$/.test(id) ||
    id === "examples/publishing/components/workshop/wheel.simon"
  ) {
    return {
      role: "module-library",
      nonStandalone: false,
      reason: "standalone module unit imported by other examples",
    };
  }
  if (id.includes("/published/") || id.endsWith("/source.simon")) {
    return { role: "published-source", nonStandalone: false, reason: "published source copy" };
  }
  return { role: "kernel-program", nonStandalone: false };
}

export function buildComparison(cache = null) {
  const referenceLimits = { ...DEFAULT_LIMITS, ...limits };
  const ids = execFileSync("git", ["ls-files", "-z", "examples"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((id) => id.endsWith(".simon"))
    .sort();
  const report = [];
  for (const id of ids) {
    const source = readFileSync(resolve(root, id), "utf8");
    const reference = parse(source, referenceLimits);
    const referenceAccepted = Boolean(reference.ast) && reference.diagnostics.length === 0;
    const referenceCode = reference.diagnostics[0]?.code ?? null;
    const classification = classifyExample(id);
    let candidate;
    let executionError = null;
    try {
      const p = cache && cache.has(id) ? cache.get(id) : parseSource(source);
      candidate = {
        accepted: p.ok,
        ...(p.ok
          ? {}
          : {
              code: p.code,
              category: p.category,
              problem: p.problem,
              diagnostic: p.diagnostic,
            }),
      };
    } catch (error) {
      executionError = error instanceof Error ? error.message : String(error);
      candidate = { accepted: false, error: executionError };
    }
    let verdict;
    let detail;
    if (executionError !== null) {
      verdict = "execution-error";
      detail = "candidate-error";
    } else if (referenceAccepted && candidate.accepted) {
      verdict = "agreement";
      detail = "both-accept";
    } else if (!referenceAccepted && !candidate.accepted) {
      verdict = "agreement";
      detail = "both-reject";
    } else if (referenceAccepted && !candidate.accepted) {
      verdict = "missed-valid";
      detail = "reference-valid-candidate-rejected";
    } else {
      verdict = "accepted-invalid";
      detail = "reference-invalid-candidate-accepted";
    }
    report.push({
      path: id,
      verdict,
      detail,
      reference: {
        accepted: referenceAccepted,
        code: referenceCode,
        diagnosticCount: reference.diagnostics.length,
      },
      candidate,
      ...classification,
    });
  }
  const counts = {
    "missed-valid": report.filter((row) => row.verdict === "missed-valid").length,
    "accepted-invalid": report.filter((row) => row.verdict === "accepted-invalid").length,
    agreement: report.filter((row) => row.verdict === "agreement").length,
    "execution-error": report.filter((row) => row.verdict === "execution-error").length,
    "both-accept": report.filter((row) => row.detail === "both-accept").length,
    "both-reject": report.filter((row) => row.detail === "both-reject").length,
    total: report.length,
  };
  const nonStandalone = report
    .filter((row) => row.nonStandalone)
    .map((row) => ({ path: row.path, role: row.role, reason: row.reason }));
  return {
    format: comparisonFormat,
    acceptedBase,
    counts,
    nonStandaloneCount: nonStandalone.length,
    nonStandalone,
    paths: report,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const report = buildComparison();
  const json = JSON.stringify(report, null, 2) + "\n";
  const outIndex = process.argv.indexOf("--output");
  if (outIndex >= 0 && process.argv[outIndex + 1]) {
    writeFileSync(resolve(process.argv[outIndex + 1]), json);
  } else {
    process.stdout.write(json);
  }
}
