// The TypeScript front end is only an oracle here. No reference data enters parseSource.
import assert from "node:assert/strict";
import { DEFAULT_LIMITS, checkPure, plan } from "../../../dist/src/runtime.js";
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
    RAT: "rat",
    HOLE: "hole",
    EOF: "eof",
  };
  for (const [i, t] of reference.entries()) {
    const { start, end } = t.span,
      raw = text.slice(start, end);
    assert.deepEqual(
      [
        tokens[i].kind,
        tokens[i].raw,
        tokens[i].value,
        tokens[i].line,
        tokens[i].start,
        tokens[i].end,
      ],
      [kinds[t.kind] ?? raw, raw, t.value, t.span.line, start, end],
      name + " token " + i,
    );
  }
  const actual = new Set(),
    stack = [],
    roots = [];
  let pos = 0;
  for (const { name: kind, index } of events) {
    assert.equal(index, pos);
    if (kind === "token") {
      const token = {
        ...tokens[pos],
        tokenKind: tokens[pos].kind,
        kind: "token",
        index: pos,
      };
      if (stack.length) stack.at(-1).children.push(token);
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
      const node = {
        kind: open.kind,
        index: open.index,
        start: tokens[open.index].start,
        end: tokens[pos - 1].end,
        children: open.children,
      };
      if (!stack.length) roots.push(node);
      else stack.at(-1).children.push(node);
    } else stack.push({ kind, index, children: [] });
  }
  assert.equal(pos, tokens.length);
  assert.equal(stack.length, 0);
  const { ast, diagnostics } = parse(text, referenceLimits);
  assert.deepEqual(diagnostics, []);
  const actualDecls = topDeclarations(roots).map(normalizeSelfDeclaration);
  const expectedDecls = [
    ["Alias", ast.typeAliases],
    ["Variant", ast.variants ?? []],
    ["Function", ast.functions],
    ["Handler", ast.handlers],
  ]
    .flatMap(([kind, items]) =>
      items.map((decl) => ({
        kind,
        name: decl.name ?? decl.event,
        exported: Boolean(decl.exported),
        span: refSpan(decl),
      })),
    )
    .sort((a, b) => a.span[0] - b.span[0]);
  assert.deepEqual(actualDecls, expectedDecls, name + " declarations");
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
  verifyDeep(name, ast, roots);
  console.log(
    name,
    JSON.stringify({
      tokens: tokens.length - 1,
      declarations: actualDecls.length,
      checkedSpans: nodes.size,
      events: events.length,
      fuel: metrics.fuelUsed,
      allocations: metrics.allocationsUsed,
    }),
  );
  return { actual, tokens, events, roots, ast };
}
const selfSpan = (node) => [node.start, node.end];
const refSpan = (node) => [node.span.start, node.span.end];
const declarationKinds = new Set(["Alias", "Variant", "Function", "Handler"]);
function topDeclarations(roots) {
  const out = [];
  for (const root of roots) {
    if (declarationKinds.has(root.kind)) out.push({ node: root, exported: false });
    else if (root.kind === "Export") {
      const child = root.children.find((item) => declarationKinds.has(item.kind));
      if (child) out.push({ node: child, exported: true });
    }
  }
  return out;
}
function normalizeSelfDeclaration(item) {
  return {
    kind: item.node.kind,
    name: item.node.children[1].raw,
    exported: item.exported,
    span: selfSpan(item.node),
  };
}
const direct = (node, kind) => node.children.filter((child) => child.kind === kind);
const patternKinds = new Set([
  "LiteralPattern",
  "IdentifierPattern",
  "WildcardPattern",
  "VariantPattern",
  "RecordPattern",
]);
const directPatterns = (node) =>
  node.children.filter((child) => patternKinds.has(child.kind));

function syntaxNodes(value, kind, out = []) {
  if (!Array.isArray(value)) return out;
  for (const node of value) {
    if (node.kind === kind) out.push(node);
    syntaxNodes(node.children, kind, out);
  }
  return out;
}
function astNodes(value, kind, out = []) {
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) astNodes(item, kind, out);
    return out;
  }
  if (value.kind === kind) out.push(value);
  for (const item of Object.values(value)) astNodes(item, kind, out);
  return out;
}
function letStatements(value, out = []) {
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) letStatements(item, out);
    return out;
  }
  if (value.lets) out.push(...value.lets);
  for (const item of Object.values(value)) letStatements(item, out);
  return out;
}

function normalizeSelfPatternField(field) {
  const nested = directPatterns(field);
  const name = field.children[0].raw;
  return {
    name,
    shorthand: !nested.length,
    pattern: nested.length
      ? normalizeSelfPattern(nested[0])
      : { kind: "IdentPat", name, span: selfSpan(field) },
    span: selfSpan(field),
  };
}
function normalizeRefPatternField(field) {
  return {
    name: field.name,
    shorthand: Boolean(field.shorthand),
    pattern: normalizeRefPattern(field.pattern),
    span: refSpan(field),
  };
}
function normalizeSelfPattern(node) {
  const span = selfSpan(node);
  if (node.kind === "WildcardPattern") return { kind: "WildcardPat", span };
  if (node.kind === "IdentifierPattern")
    return { kind: "IdentPat", name: node.children[0].raw, span };
  if (node.kind === "LiteralPattern") return { kind: "LitPat", span };
  if (node.kind === "RecordPattern")
    return {
      kind: "RecordPat",
      fields: direct(node, "PatternField").map(normalizeSelfPatternField),
      span,
    };
  const nested = directPatterns(node);
  const positional = node.children.some(
    (child) => child.kind === "token" && child.raw === "(",
  );
  const record = direct(node, "RecordPattern")[0];
  const tags = node.children.filter(
    (child) => child.kind === "token" && child.tokenKind === "id",
  );
  const qualified = node.children.some(
    (child) => child.kind === "token" && child.raw === ".",
  );
  return {
    kind: "VariantPat",
    qualifier: qualified ? tags[0].raw : null,
    tag: qualified ? tags[1].raw : tags[0].raw,
    fields:
      !positional && record
        ? direct(record, "PatternField").map(normalizeSelfPatternField)
        : [],
    positional: positional ? normalizeSelfPattern(nested[0]) : null,
    span,
  };
}
function normalizeRefPattern(pattern) {
  const span = refSpan(pattern);
  if (pattern.kind === "WildcardPat") return { kind: pattern.kind, span };
  if (pattern.kind === "IdentPat")
    return { kind: pattern.kind, name: pattern.name, span };
  if (pattern.kind === "LitPat") return { kind: pattern.kind, span };
  if (pattern.kind === "RecordPat")
    return {
      kind: pattern.kind,
      fields: pattern.fields.map(normalizeRefPatternField),
      span,
    };
  return {
    kind: pattern.kind,
    qualifier: pattern.qualifier ?? null,
    tag: pattern.tag,
    fields: pattern.fields.map(normalizeRefPatternField),
    positional: pattern.positional
      ? normalizeRefPattern(pattern.positional)
      : null,
    span,
  };
}
function normalizeSelfVariant(node) {
  return {
    name: node.children[1].raw,
    constructors: direct(node, "Constructor").map((ctor) => ({
      tag: ctor.children[0].raw,
      fields: direct(ctor, "Field").map((field) => ({
        name: field.children[0].raw,
        span: selfSpan(field),
      })),
      span: selfSpan(ctor),
    })),
    span: selfSpan(node),
  };
}
function normalizeRefVariant(variant) {
  return {
    name: variant.name,
    constructors: variant.constructors.map((ctor) => ({
      tag: ctor.tag,
      fields: ctor.fields.map((field) => ({
        name: field.name,
        span: refSpan(field),
      })),
      span: refSpan(ctor),
    })),
    span: refSpan(variant),
  };
}
function normalizeSelfBinding(node) {
  const pattern = direct(node, "RecordPattern")[0];
  return {
    name: pattern ? "" : node.children[1].raw,
    pattern: pattern ? normalizeSelfPattern(pattern) : null,
    span: selfSpan(node),
  };
}
function normalizeRefBinding(binding) {
  return {
    name: binding.name,
    pattern: binding.pattern ? normalizeRefPattern(binding.pattern) : null,
    span: refSpan(binding),
  };
}
function normalizeSelfConstruction(node) {
  const tags = node.children.filter(
    (child) => child.kind === "token" && child.tokenKind === "id",
  );
  const qualified = tags.length > 1;
  return {
    qualifier: qualified ? tags[0].raw : null,
    tag: qualified ? tags[1].raw : tags[0].raw,
    fields: direct(node, "Member").map((field) => ({
      name: field.children[0].raw,
      shorthand: !field.children.some(
        (child) => child.kind === "token" && child.raw === ":",
      ),
      span: selfSpan(field),
    })),
    span: selfSpan(node),
  };
}
function normalizeRefConstruction(node) {
  return {
    qualifier: node.qualifier ?? null,
    tag: node.tag,
    fields: node.fields.map((field) => ({
      name: field.name,
      shorthand: Boolean(field.shorthand),
      span: refSpan(field),
    })),
    span: refSpan(node),
  };
}
function normalizeSelfRat(node) {
  const token = node.children[0];
  const slash = token.raw.indexOf("/");
  return {
    num: Number(token.raw.slice(0, slash)),
    den: Number(token.raw.slice(slash + 1, -1)),
    raw: token.raw,
    span: selfSpan(node),
  };
}
function normalizeRefRat(node) {
  return { num: node.num, den: node.den, raw: node.raw, span: refSpan(node) };
}
function normalizeSelfHole(node) {
  return { name: node.children[0].value, span: selfSpan(node) };
}
function normalizeRefHole(node) {
  return { name: node.name, span: refSpan(node) };
}
function primaryAtoms(roots, tokenKind) {
  return syntaxNodes(roots, "Atom").filter(
    (node) =>
      node.children.length === 1 &&
      node.children[0].kind === "token" &&
      node.children[0].tokenKind === tokenKind,
  );
}
const tokensIn = (node) =>
  node.children.filter((child) => child.kind === "token");
function normalizeSelfModule(node) {
  const nameNode = direct(node, "ModuleName")[0];
  const versionNode = direct(node, "Version")[0];
  const versionToken = versionNode
    ? tokensIn(versionNode).find((token) => token.tokenKind === "str")
    : null;
  return {
    moduleId: tokensIn(nameNode).map((token) => token.raw).join(""),
    version: versionToken ? versionToken.value : null,
    span: selfSpan(node),
  };
}
function normalizeRefModule(module) {
  return module
    ? {
        moduleId: module.moduleId,
        version: module.version ?? null,
        span: refSpan(module),
      }
    : null;
}
function normalizeSelfImport(node) {
  const idNode = direct(node, "ImportId")[0];
  const pinNode = direct(node, "Pin")[0];
  const pinToken = pinNode
    ? tokensIn(pinNode).find((token) => token.tokenKind === "str")
    : null;
  const aliasNode = direct(node, "ImportAlias")[0];
  const aliasTokens = aliasNode
    ? tokensIn(aliasNode).filter((token) => token.tokenKind === "id")
    : [];
  const itemsNode = direct(node, "ImportItems")[0];
  const items = itemsNode
    ? direct(itemsNode, "ImportItem").map((item) => {
        const nameToken = tokensIn(item).find(
          (token) => token.tokenKind === "id",
        );
        const itemAliasNode = direct(item, "ItemAlias")[0];
        const itemAliasTokens = itemAliasNode
          ? tokensIn(itemAliasNode).filter((token) => token.tokenKind === "id")
          : [];
        return {
          name: nameToken.raw,
          alias: itemAliasTokens[1]?.raw ?? null,
          span: selfSpan(item),
        };
      })
    : null;
  return {
    moduleId: tokensIn(idNode).map((token) => token.raw).join(""),
    hashPin: pinToken ? pinToken.value : null,
    alias: aliasTokens[1]?.raw ?? null,
    items,
    span: selfSpan(node),
  };
}
function normalizeRefImport(module) {
  return {
    moduleId: module.moduleId,
    hashPin: module.hashPin ?? null,
    alias: module.alias ?? null,
    items: module.items
      ? module.items.map((item) => ({
          name: item.name,
          alias: item.alias ?? null,
          span: refSpan(item),
        }))
      : null,
    span: refSpan(module),
  };
}
function verifyDeep(name, ast, roots) {
  const actualModule = roots.find((node) => node.kind === "Module");
  assert.deepEqual(
    actualModule ? normalizeSelfModule(actualModule) : null,
    normalizeRefModule(ast.moduleDecl ?? null),
    name + " module declaration",
  );
  assert.deepEqual(
    roots.filter((node) => node.kind === "Import").map(normalizeSelfImport),
    (ast.imports ?? []).map(normalizeRefImport),
    name + " imports",
  );
  assert.deepEqual(
    syntaxNodes(roots, "QualifiedType").map((node) => ({
      name: tokensIn(node).map((token) => token.raw).join(""),
      span: selfSpan(node),
    })),
    astNodes(ast, "NamedType")
      .filter((type) => type.name.includes("."))
      .map((type) => ({ name: type.name, span: refSpan(type) })),
    name + " qualified type references",
  );
  assert.deepEqual(
    topDeclarations(roots)
      .filter((item) => item.node.kind === "Variant")
      .map((item) => normalizeSelfVariant(item.node)),
    (ast.variants ?? []).map(normalizeRefVariant),
    name + " variant declarations",
  );
  const actualMatches = syntaxNodes(roots, "Match");
  const expectedMatches = astNodes(ast, "MatchExpr");
  assert.equal(actualMatches.length, expectedMatches.length, name + " matches");
  for (const [i, expected] of expectedMatches.entries()) {
    const actualPatterns = direct(actualMatches[i], "Arm").flatMap(directPatterns);
    assert.deepEqual(
      actualPatterns.map(normalizeSelfPattern),
      expected.arms.map((arm) => normalizeRefPattern(arm.pattern)),
      name + " match " + i + " patterns",
    );
  }
  assert.deepEqual(
    syntaxNodes(roots, "Binding").map(normalizeSelfBinding),
    letStatements(ast).map(normalizeRefBinding),
    name + " let bindings",
  );
  assert.deepEqual(
    syntaxNodes(roots, "VariantConstruction").map(normalizeSelfConstruction),
    astNodes(ast, "VariantCtorExpr").map(normalizeRefConstruction),
    name + " variant constructions",
  );
  assert.deepEqual(
    primaryAtoms(roots, "rat").map(normalizeSelfRat),
    astNodes(ast, "RatLit").map(normalizeRefRat),
    name + " rational literals",
  );
  assert.deepEqual(
    primaryAtoms(roots, "hole").map(normalizeSelfHole),
    astNodes(ast, "HoleExpr").map(normalizeRefHole),
    name + " typed holes",
  );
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

for (const f of ["cue", "record-let", "alias", "construction", "patterns"])
  verify(f, read("fixtures/" + f + ".simon"));

const moduleCases = [
  ["selection-split-alias", "import a {x as\ny}"],
  ["selection-comment-alias", "import a {x as // local\r\ny}"],
  [
    "module-exports",
    'module a.b.c version "1.2.3-beta"\nexport type Point = {x:num,y:num}\nexport type Shape = | Square {side:num} | Circle {r:num}\nexport fn make()->Point {{x:1,y:2}}',
  ],
  [
    "module-context",
    "type module=num\nfn import(version:num)->num {let as=version as}\nfn export(module:num)->num {module}",
  ],
  [
    "module-version-name",
    "module version.version\nfn f()->num{1}",
  ],
  [
    "module-imports",
    'import local.none as m\nimport local.other @ "sha256:AbC_123-unchanged" as h\nimport local.items {\n  Point,\n  translate as move,\n  And as __proto__,\n}\nimport empty.mod {}\nfn f(x:m.T)->m.T {h.run(m.make(x))}',
  ],
  [
    "import-without-module",
    "import standalone.pkg as p\nfn g(x:p.T)->p.T {p.identity(x)}",
  ],
  [
    "module-version-escapes",
    'module escaped version "a\\nA"\nfn f()->num{1}',
  ],
  [
    "module-selection-crlf",
    'import a.b {\r\n  // names\r\n  Point,\r\n  translate as move,\r\n}\r\nfn f()->num{1}',
  ],
  [
    "module-contextual-parameters",
    "fn contextual(module:num, version:num, as:num, import:num, export:num)->num {module + version + as + import + export}\nfn expr1(version:num)->num = version\nfn expr2(as:num)->num = as",
  ],
];
for (const [name, text] of moduleCases) verify(name, text);

const literalCases = [
  ["rational", "fn pulse()->num = 1/4r"],
  ["rational-leading-zeroes", "fn pulse()->num = 01/02r"],
  ["rational-max-safe", "fn pulse()->num = 9007199254740991/1r"],
  ["rational-adjacent", "fn pulse()->num {1/2r+3}"],
  ["rational-then-field", "fn pulse()->text {1/2r.foo}"],
  ["rational-group-field", "fn pulse()->text {-(1/2r).foo}"],
  ["rational-group-expr", "fn pulse()->num {-(1/2r+0)}"],
  ["division", "fn pulse()->num {1 / 4}"],
  ["hole", "fn hue()->num {?colour}"],
  ["escape-braced", 'fn note()->text {"\\u{1F3B5}"}'],
  ["escape-pair", 'fn note()->text {"\\uD83C\\uDFB5"}'],
  ["escape-emoji-tail", 'fn note()->text {"\\u0041🎵"}'],
  ["escape-fixed-four", 'fn note()->text {"\\u0041\\u12345"}'],
  ["escape-nul", 'fn note()->text {"\\u{0}\\u{000000}"}'],
];
for (const [name, text] of literalCases) verify(name, text);

const unaryRationalInvalid = [
  "fn f()->num {if -1/3r {1} else {0}}",
  "fn f()->num {match -(2/3r) {_ => 1}}",
  "fn f()->num {if !-1/3r {1} else {0}}",
  "fn f()->num {match --1/3r {_ => 1}}",
  "fn f()->num {match -((2/3r)) {_ => 1}}",
];
for (const text of unaryRationalInvalid) {
  assert.ok(
    parse(text, referenceLimits).diagnostics.some(
      (diagnostic) => diagnostic.code === "UNARY_RATIONAL_UNSUPPORTED",
    ),
    "reference did not reject unary rational " + text,
  );
  const r = parseSource(text);
  assert.equal(r.ok, false, text);
  assert.ok(r.problem && r.offset >= 0 && r.offset <= text.length);
}

const valueText =
  'fn note()->text {"\\u{1F3B5}"}\nfn hue()->num {?colour}\nfn pulse()->num = 01/02r';
const valued = verify("literal values", valueText);
const stringToken = valued.tokens.find((t) => t.kind === "str");
assert.equal(stringToken.raw, '"\\u{1F3B5}"');
assert.equal(stringToken.value, "🎵");
const holeToken = valued.tokens.find((t) => t.kind === "hole");
const holeStart = valueText.indexOf("?colour");
assert.equal(holeToken.raw, "?colour");
assert.equal(holeToken.value, "colour");
assert.deepEqual([holeToken.start, holeToken.end], [holeStart, holeStart + 7]);
assert.equal(valueText.slice(holeToken.start + 1, holeToken.end), holeToken.value);
const ratToken = valued.tokens.find((t) => t.kind === "rat");
const ratStart = valueText.indexOf("01/02r");
assert.equal(ratToken.raw, "01/02r");
assert.equal(ratToken.value, "01/02r");
assert.deepEqual([ratToken.start, ratToken.end], [ratStart, ratStart + 6]);

const incomplete = checkPure("fn hue()->num {?colour}", {});
assert.equal(incomplete.status, "incomplete");
assert.equal(incomplete.diagnostics.length, 0);
assert.deepEqual(
  incomplete.holes.map((hole) => [hole.name, hole.span.start, hole.span.end]),
  [["colour", 15, 22]],
);
const incompletePlan = plan(incomplete, "hue", null, null);
assert.equal(incompletePlan.ok, false);
assert.equal(incompletePlan.error.code, "PROGRAM_INCOMPLETE");

const math = "fn calc()->num {2+3*4}";
const { actual } = verify("precedence", math);
assert.ok(actual.has(key("Product", math.indexOf("3"), math.indexOf("4") + 1)));
verify("unicode", '// a comment\r\nfn note()->text {"🎵\\n\\"x\\""}');
const moduleInvalid = [
  ["module a\nmodule b", "DUPLICATE_MODULE_DECL"],
  ["import a\nmodule b", "MODULE_DECL_ORDER"],
  ["fn f()->num{1}\nmodule a", "MODULE_DECL_ORDER"],
  ["fn f()->num{1}\nimport a", "IMPORT_AFTER_DECL"],
  ["export on go()->list<action>{[]}", "EXPORT_HANDLER_FORBIDDEN"],
  ['import "https://example.invalid/x"', "REMOTE_IMPORT_FORBIDDEN"],
  ["import http://example.invalid/x", "REMOTE_IMPORT_FORBIDDEN"],
  ["import /abs/path", "REMOTE_IMPORT_FORBIDDEN"],
  ["import ../music", "UNEXPECTED_TOKEN"],
  ["module __proto__.x", "FORBIDDEN_KEY"],
  ["import constructor.x as h", "FORBIDDEN_KEY"],
  ["import a.b as __proto__", "FORBIDDEN_KEY"],
  ["import a.b { X Y }", "UNEXPECTED_TOKEN"],
  ["import a.b { X,, Y }", "UNEXPECTED_TOKEN"],
  ["import a.b { X as }", "UNEXPECTED_TOKEN"],
  ["import a.b\n{ Point }", "EXPECTED_DECL"],
  ["import a.b\nas b", "EXPECTED_DECL"],
  ['import a.b\n@ "hash"', "EXPECTED_DECL"],
  ["import a.b { Point\nas P }", "UNEXPECTED_TOKEN"],
  ['module foo version\n"x"', "UNEXPECTED_TOKEN"],
  ['module foo\nversion "x"\nfn f()->num{1}', "EXPECTED_DECL"],
  ["export 1", "EXPECTED_DECL"],
  ["module\nfoo", "UNEXPECTED_TOKEN"],
  ["module foo.\nbar", "UNEXPECTED_TOKEN"],
  ["import\nfoo", "UNEXPECTED_TOKEN"],
  ["import a\n.b", "EXPECTED_DECL"],
  ["import a.\nb", "UNEXPECTED_TOKEN"],
  ["import a as\nb", "UNEXPECTED_TOKEN"],
  ["export\nfn a()->num = 1", "EXPECTED_DECL"],
  ["fn f(module:num)->num = module", "EXPR_BODY_EMPTY"],
  ["fn f(import:num)->num = import", "EXPR_BODY_EMPTY"],
  ["fn f(export:num)->num = export", "EXPR_BODY_EMPTY"],
  ["module\r\nfoo", "UNEXPECTED_TOKEN"],
  ["module foo.\r\nbar", "UNEXPECTED_TOKEN"],
  ["import\r\nfoo", "UNEXPECTED_TOKEN"],
  ["import a\r\n.b", "EXPECTED_DECL"],
  ["import a.\r\nb", "UNEXPECTED_TOKEN"],
  ["import a as\r\nb", "UNEXPECTED_TOKEN"],
  ["export\r\nfn a()->num = 1", "EXPECTED_DECL"],
  ["module // comment\nfoo", "UNEXPECTED_TOKEN"],
  ["module foo. // comment\nbar", "UNEXPECTED_TOKEN"],
  ["import // comment\nfoo", "UNEXPECTED_TOKEN"],
  ["import a // comment\n.b", "EXPECTED_DECL"],
  ["import a. // comment\nb", "UNEXPECTED_TOKEN"],
  ["import a as // comment\nb", "UNEXPECTED_TOKEN"],
  ["export // comment\nfn a()->num = 1", "EXPECTED_DECL"],
  ["fn f(module:num)->num = // comment\nmodule", "EXPR_BODY_EMPTY"],
  ["fn f(module:num)->num = // comment\r\nmodule", "EXPR_BODY_EMPTY"],
];
for (const [text, code] of moduleInvalid) {
  assert.ok(
    parse(text, referenceLimits).diagnostics.some(
      (diagnostic) => diagnostic.code === code,
    ),
    "reference did not reject module case " + text,
  );
  const r = parseSource(text);
  assert.equal(r.ok, false, text);
  assert.ok(r.problem && r.offset >= 0 && r.offset <= text.length);
}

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
  "type Cue = Off |",
  "type Cue = Flash { level: }",
  "type Cue = Flash { level:num",
  "fn bad(c:Cue)->num {match c { Flash { level: } => level }}",
  "fn bad(p:{a:num})->num {let {a:}=p 1}",
  "fn bad(c:Option<num>)->num {match c { Some( => 0 }}",
  "fn bad(p:{a:num})->num {match p { {a:} => 0 }}",
  "fn bad(c:Cue)->num {match c { Off 0 }}",
  "fn pulse()->num {1/0r}",
  "fn pulse()->num {9007199254740992/1r}",
  "fn pulse()->num {1/2rr}",
  "fn pulse()->num {1/2.5r}",
  "fn pulse()->num {1/2r3}",
  "fn pulse()->num {1r}",
  "fn pulse()->num {-1/2r}",
  "fn pulse()->num {-(1/2r)}",
  "fn hue()->num {?}",
  'fn note()->text {"\\u{D800}"}',
  'fn note()->text {"\\u{110000}"}',
  'fn note()->text {"\\u{}"}',
  'fn note()->text {"\\u{1F3B5"}',
  'fn note()->text {"\\u12"}',
  'fn note()->text {"\\u123🎵"}',
  'fn note()->text {"\\u12🎵"}',
  'fn note()->text {"\\uD83C🎵"}',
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
console.log(
  invalid.length + moduleInvalid.length,
  "negative fixtures rejected",
);
