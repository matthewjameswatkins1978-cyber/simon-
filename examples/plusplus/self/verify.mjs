// The TypeScript front end is only an oracle here. No reference data enters parseSource.
import assert from "node:assert/strict";
import { DEFAULT_LIMITS } from "../../../dist/src/runtime.js";
import { parse } from "../../../dist/src/core/parser.js";
import { lex } from "../../../dist/src/core/lexer.js";
import { limits, parseSource, read, source } from "./engine.mjs";
const referenceLimits = { ...DEFAULT_LIMITS, ...limits };
const key = (kind, a, b) => kind + " " + a + ".." + b;
function verify(name, text) {
  const { ok, problem, offset, tokens, events, metrics } = parseSource(text);
  assert.ok(
    ok,
    name +
      " " +
      problem +
      " at " +
      offset +
      " " +
      text.slice(offset, offset + 35),
  );
  const result = lex(text, referenceLimits);
  assert.deepEqual(result.diagnostics, []);
  const reference = result.tokens.filter((t) => t.kind !== "NEWLINE");
  assert.equal(tokens.length, reference.length, name);
  const kinds = {
    IDENT: "id",
    NUM: "num",
    TEXT: "str",
    BOOL: "bool",
    EOF: "eof",
  };
  for (const [i, t] of reference.entries()) {
    const { start, end } = t.span,
      raw = text.slice(start, end);
    assert.deepEqual(
      [tokens[i].kind, tokens[i].raw, tokens[i].start, tokens[i].end],
      [kinds[t.kind] ?? raw, raw, start, end],
      name + " token " + i,
    );
  }
  const actual = new Set(),
    stack = [],
    decls = [];
  let pos = 0;
  for (const { name: kind, index } of events) {
    assert.equal(index, pos);
    if (kind === "token") {
      pos++;
      continue;
    }
    if (kind === "close") {
      const open = stack.pop();
      assert.ok(open && open.index < pos);
      const span = key(
        open.kind,
        tokens[open.index].start,
        tokens[pos - 1].end,
      );
      actual.add(span);
      if (!stack.length) decls.push(span + " " + tokens[open.index + 1].raw);
    } else stack.push({ kind, index });
  }
  assert.equal(pos, tokens.length);
  assert.equal(stack.length, 0);
  const { ast, diagnostics } = parse(text, referenceLimits);
  assert.deepEqual(diagnostics, []);
  const want = [
    ["Alias", ast.typeAliases],
    ["Function", ast.functions],
    ["Handler", ast.handlers],
  ]
    .flatMap(([kind, items]) =>
      items.map((d) => [
        d.span.start,
        key(kind, d.span.start, d.span.end) + " " + (d.name ?? d.event),
      ]),
    )
    .sort((a, b) => a[0] - b[0])
    .map((p) => p[1]);
  assert.deepEqual(decls, want, name + " declarations");
  const nodes = new Set();
  function visit(x) {
    if (!x || typeof x !== "object") return;
    const kind = {
      IfExpr: "If",
      MatchExpr: "Match",
      RecordLit: "Record",
      RecordUpdateExpr: "Record",
    }[x.kind];
    if (kind) nodes.add(key(kind, x.span.start, x.span.end));
    if (x.lets)
      for (const binding of x.lets)
        nodes.add(key("Binding", binding.span.start, binding.span.end));
    Object.values(x).forEach(visit);
  }
  visit(ast);
  const got = [...actual].filter((s) => /^(If|Match|Record|Binding) /.test(s));
  const missing = [...nodes].filter((s) => !actual.has(s)),
    extra = got.filter((s) => !nodes.has(s));
  assert.ok(
    !missing.length && !extra.length,
    name + " missing " + missing.slice(0, 4) + " extra " + extra.slice(0, 4),
  );
  console.log(
    name,
    JSON.stringify({
      tokens: tokens.length - 1,
      declarations: decls.length,
      checkedSpans: nodes.size,
      events: events.length,
      fuel: metrics.fuelUsed,
      allocations: metrics.allocationsUsed,
    }),
  );
  return { actual, tokens, events };
}
const self = verify("self", source);
// Reconstruct from the token spellings alone, without comments or source gaps.
// Whitespace between tokens prevents adjacent operators from fusing.
const rebuilt = self.tokens.map((t) => t.raw).join(" ");
const replay = verify("round trip", rebuilt);
assert.deepEqual(replay.events, self.events);
assert.deepEqual(
  replay.tokens.map((t) => t.raw),
  self.tokens.map((t) => t.raw),
);
for (const f of ["score", "expression", "lexer", "branches"])
  verify(f, read("../" + f + ".simon"));

const math = "fn calc()->num {2+3*4}";
const { actual } = verify("precedence", math);
assert.ok(actual.has(key("Product", math.indexOf("3"), math.indexOf("4") + 1)));
verify("unicode", '// a comment\r\nfn note()->text {"🎵\\n\\"x\\""}');
const invalid = [
  "fn bad(x:num -> num {x}",
  "type T={a:num b:text}",
  "fn bad()->num {1+}",
  "fn bad()->num {if true {1}}",
  "on go()->list<action>{[}",
  "fn bad()->num {let x=1}",
  "fn bad()->num {match 2 {1 => 1, _ 2}}",
  'fn bad()->text {"oops}',
  'fn bad()->text {"\\q"}',
  "fn bad()->num {1} ignored",
  "fn bad()->num {1e999}",
  "fn bad()->num {1} // trailing comment\n@",
];
for (const text of invalid) {
  assert.ok(
    parse(text, referenceLimits).diagnostics.length,
    "reference accepted " + text,
  );
  const r = parseSource(text);
  assert.equal(r.ok, false, text);
  assert.ok(r.problem && r.offset >= 0 && r.offset <= text.length);
}
console.log(invalid.length, "negative fixtures rejected");
