import { checkAstCore, checkCore } from "./checker.js";
import { computeFunctionSummaries } from "./summary.js";
import { CheckedProgram, Context, Program } from "./types.js";

export function check(source: string, context: Context): CheckedProgram {
  return checkCore(source, context, computeFunctionSummaries);
}

export function checkAst(
  ast: Program,
  source: string,
  syntax: "canonical" | "compact",
  context: Context,
  precomputedRevision?: string
): CheckedProgram {
  return checkAstCore(ast, source, syntax, context, precomputedRevision, computeFunctionSummaries);
}

// Pure check entry point. Each check starts with a fresh, empty capability table.
// Caller-supplied libraries remain trusted code, just as for check().
export function checkPure(
  source: string,
  options: Pick<Context, "libraries" | "limits" | "recursionDepth"> = {}
): CheckedProgram {
  return check(source, {
    manifest: { capabilities: new Map() },
    recursionDepth: options.recursionDepth,
    libraries: options.libraries,
    limits: options.limits,
  });
}
