// This driver loads the bootstrap programme and passes only raw text to its handler.
import { checkPure, plan } from "../../../dist/src/runtime.js";
import { STD_TEXT } from "../../../dist/src/stdlib/text.js";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const limits = Object.freeze({
  maxSourceBytes: 32768,
  maxStringLength: 32768,
  maxListLength: 400000,
  maxAstNodes: 12000,
  maxFuel: 30000000,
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
export function parseSource(text) {
  const p = plan(program, "parse", { source: text }, null);
  if (!p.ok) throw Error(JSON.stringify(p.error));
  if (p.actions.length) throw Error("Unexpected action");
  return { ...p.state, metrics: p.metrics };
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const file = process.argv.slice(2).find((a) => a !== "--tree");
  const text = file ? readFileSync(file, "utf8") : source;
  const result = parseSource(text);
  if (process.argv.includes("--tree")) console.log(JSON.stringify(result));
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
    const lines = text.slice(0, result.offset).split("\n");
    console.error(
      (file ?? "parse.simon") +
        ":" +
        lines.length +
        ":" +
        (lines.at(-1).length + 1) +
        " " +
        result.problem,
    );
  }
  if (!result.ok) process.exitCode = 1;
}
