// Deterministic 008A benchmark fixtures: self, 4/8/16/32 declarations and an
// equal-token shallow/deep pair. Kept outside tracked .simon paths so the
// accepted 133-path syntax corpus is unchanged.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { repeatedSource, scalingSizes } from "./scaling.mjs";

export const profileFormat = "pi-simon-008a-profile-v1";
export const profileFixtureFormat = "pi-simon-008a-fixtures-v1";
export const acceptedBase = "676808d14ecdd8495975e941764d85d9a7aec735";
export const profileStageIds = ["scan", "parse", "index-no-events", "full", "resolve"];

const readSelf = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

export function equalTokenShallowSource() {
  const parts = [];
  for (let i = 0; i < 15; i++) parts.push(`fn s${i}()->num { ${i} }\n`);
  return parts.join("");
}

export function equalTokenDeepSource() {
  return "fn deep()->num { " + "(".repeat(63) + "1" + ")".repeat(63) + " }\n";
}

export function profileCases(parseSourceText = readSelf("parse.simon")) {
  const cases = [
    {
      id: "self",
      kind: "self",
      description: "accepted parse.simon bootstrap source (40,198 bytes)",
      generator: "accepted examples/plusplus/self/parse.simon",
      // Preserve the recorded Windows fixture offsets on LF checkouts.
      source: parseSourceText.replace(/\r?\n/g, "\r\n"),
    },
    ...scalingSizes.map((count) => ({
      id: `repeat-${count}`,
      kind: "repeat-declarations",
      declarations: count,
      description: `${count} repeated declarations reusing scaling.mjs repeatedSource(${count})`,
      generator: `examples/plusplus/self/scaling.mjs repeatedSource(${count})`,
      source: repeatedSource(count),
    })),
    {
      id: "equal-token-shallow",
      kind: "equal-token",
      pair: "equal-token-135",
      nesting: "shallow",
      description: "15 flat function declarations, 135 significant tokens",
      generator: "equalTokenShallowSource() in profile-fixtures.mjs",
      source: equalTokenShallowSource(),
    },
    {
      id: "equal-token-deep",
      kind: "equal-token",
      pair: "equal-token-135",
      nesting: "deep",
      nestingDepthHint: 63,
      description: "one function with 63 nested parentheses, 135 significant tokens",
      generator: "equalTokenDeepSource() in profile-fixtures.mjs",
      source: equalTokenDeepSource(),
    },
  ];
  return cases.map((item) => ({
    ...item,
    bytes: Buffer.byteLength(item.source, "utf8"),
    sha256: sha256(item.source),
  }));
}
