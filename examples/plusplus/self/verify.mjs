// The TypeScript front end is only an oracle here. No reference data enters parseSource.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LIMITS, checkPure, plan } from "../../../dist/src/runtime.js";
import { parse } from "../../../dist/src/core/parser.js";
import { lex } from "../../../dist/src/core/lexer.js";
import { STD_TEXT } from "../../../dist/src/stdlib/text.js";
import { STD_COLLECTIONS } from "../../../dist/src/stdlib/collections.js";
import { definitionAt, formatDiagnostic, formatLookup, formatOutline, limits, lookup, offsetPosition, outline, parseSource, read, resolveSource, resolverSource, source } from "./engine.mjs";
import { verifyIndex } from "./index-check.mjs";
import { acceptedBase as mutationBase, buildMutations, mutationFormat, runMutations } from "./mutations.mjs";
import { acceptedBase as comparisonBase, buildComparison, comparisonFormat } from "./compare.mjs";
import { acceptedBase as scalingBase, repeatedSource, scalingFormat, scalingSizes } from "./scaling.mjs";
const referenceLimits = { ...DEFAULT_LIMITS, ...limits };
const key = (kind, a, b) => kind + " " + a + ".." + b;
function verify(name, text) {
  const sourceResult = parseSource(text);
  const { ok, problem, offset, tokens, events, index, metrics } = sourceResult;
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
  verifyIndex(name, text, index, tokens, events, ast);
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
  return { actual, tokens, events, roots, ast, index, result: sourceResult };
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
const expressionChainKinds = new Set([
  "Or",
  "And",
  "Equality",
  "Compare",
  "Sum",
  "Product",
]);
const operatorTokens = new Set([
  "+", "-", "++", "*", "/", "%", "||", "&&", "==", "!=", "<", ">", "<=", ">=",
]);
function firstExprChild(node) {
  return node.children.find((child) => child.kind !== "token");
}
function isGroupAtom(node) {
  if (node.kind !== "Atom") return false;
  const toks = tokensIn(node);
  return (
    toks.length >= 2 &&
    toks[0].raw === "(" &&
    toks[toks.length - 1].raw === ")" &&
    node.children.some((child) => child.kind !== "token")
  );
}
function selfExprSpan(node) {
  if (node.kind === "Expr") {
    const pipes = direct(node, "PipeRhs");
    if (pipes.length) {
      const firstNode = node.children.find(
        (child) => child.kind !== "token" && child.kind !== "PipeRhs",
      );
      const lastTarget = firstExprChild(pipes[pipes.length - 1]);
      return [selfExprSpan(firstNode)[0], selfExprSpan(lastTarget)[1]];
    }
    const child = firstExprChild(node);
    return child ? selfExprSpan(child) : selfSpan(node);
  }
  if (isGroupAtom(node)) return selfExprSpan(firstExprChild(node));
  if (expressionChainKinds.has(node.kind)) {
    const children = node.children.filter((child) => child.kind !== "token");
    if (children.length) {
      return [
        selfExprSpan(children[0])[0],
        selfExprSpan(children[children.length - 1])[1],
      ];
    }
  }
  if (node.kind === "Unary") {
    const toks = tokensIn(node);
    const child = firstExprChild(node);
    if (!toks.length) return selfExprSpan(child);
    const op = toks.find((token) => token.raw === "-" || token.raw === "!");
    if (!op) return selfSpan(node);
    return [op.start, selfExprSpan(child)[1]];
  }
  if (node.kind === "Range") {
    const children = node.children.filter((child) => child.kind !== "token");
    if (children.length) {
      return [
        selfExprSpan(children[0])[0],
        selfExprSpan(children[children.length - 1])[1],
      ];
    }
  }
  if (node.kind === "SimpleCall" || node.kind === "QualifiedCall" || node.kind === "ParenCall")
    return selfCallHeader(node).span;
  return selfSpan(node);
}
function selfCallHeader(node) {
  const toks = tokensIn(node);
  if (node.kind === "SimpleCall")
    return { kind: "CallExpr", name: toks[0].raw, span: selfSpan(node) };
  if (node.kind === "QualifiedCall")
    return {
      kind: "CapCallExpr",
      name: toks[0].raw + "." + toks[2].raw,
      span: selfSpan(node),
    };
  const callee = toks.find((token) => token.tokenKind === "id");
  return {
    kind: "CallExpr",
    name: callee.raw,
    span: [callee.start, node.end],
  };
}
function normalizeSelfCallSummary(node) {
  const header = selfCallHeader(node);
  const args = direct(node, "PositionalArg").map((arg) => {
    const expr = firstExprChild(arg);
    const span = expr ? selfExprSpan(expr) : selfSpan(arg);
    return { span, valueSpan: span };
  });
  const namedArgs = direct(node, "NamedArg").map((arg) => {
    const label = tokensIn(arg)[0];
    const expr = firstExprChild(arg);
    const valueSpan = expr ? selfExprSpan(expr) : selfSpan(arg);
    return { name: label.raw, span: [label.start, valueSpan[1]], valueSpan };
  });
  return { ...header, args, namedArgs };
}
function normalizeRefCallSummary(node) {
  return {
    kind: node.kind,
    name: node.kind === "CallExpr" ? node.callee : node.capability,
    args: node.args.map((arg) => {
      const span = refSpan(arg);
      return { span, valueSpan: span };
    }),
    namedArgs: (node.namedArgs ?? []).map((arg) => ({
      name: arg.name,
      span: refSpan(arg),
      valueSpan: refSpan(arg.value),
    })),
    span: refSpan(node),
  };
}
function normalizeSelfOperatorCall(node) {
  const header = selfCallHeader(node);
  const args = direct(node, "PositionalArg").map((arg) =>
    normalizeSelfOperator(firstExprChild(arg)),
  );
  const namedArgs = direct(node, "NamedArg").map((arg) => {
    const label = tokensIn(arg)[0];
    const value = normalizeSelfOperator(firstExprChild(arg));
    return {
      name: label.raw,
      value,
      span: [label.start, value.span[1]],
    };
  });
  return { ...header, args, namedArgs };
}
function normalizeSelfOperator(node) {
  if (node.kind === "Expr" || node.kind === "PipeRhs") {
    if (node.kind === "Expr") {
      const pipes = direct(node, "PipeRhs");
      if (pipes.length) {
        const firstNode = node.children.find(
          (child) => child.kind !== "token" && child.kind !== "PipeRhs",
        );
        let acc = normalizeSelfOperator(firstNode);
        for (const rhs of pipes) {
          const target = normalizeSelfOperator(firstExprChild(rhs));
          acc = {
            kind: "PipeExpr",
            left: acc,
            target,
            span: [acc.span[0], target.span[1]],
          };
        }
        return acc;
      }
    }
    return normalizeSelfOperator(firstExprChild(node));
  }
  if (node.kind === "Range") {
    const children = node.children.filter((child) => child.kind !== "token");
    if (children.length === 1) return normalizeSelfOperator(children[0]);
    return {
      kind: "RangeExpr",
      start: normalizeSelfOperator(children[0]),
      end: normalizeSelfOperator(children[1]),
      span: selfSpan(node),
    };
  }
  if (node.kind === "Atom") {
    if (isGroupAtom(node)) return normalizeSelfOperator(firstExprChild(node));
    const toks = tokensIn(node);
    if (toks.length === 1) {
      const token = toks[0];
      if (token.tokenKind === "id")
        return { kind: "Ident", name: token.raw, span: selfSpan(token) };
      if (token.tokenKind === "num") {
        const value = Number(token.raw);
        return {
          kind: "NumLit",
          value: value === 0 ? 0 : value,
          span: selfSpan(token),
        };
      }
      if (token.tokenKind === "bool")
        return { kind: "BoolLit", value: token.raw === "true", span: selfSpan(token) };
      if (token.tokenKind === "str")
        return { kind: "TextLit", value: token.value, span: selfSpan(token) };
      if (token.tokenKind === "rat") {
        const slash = token.raw.indexOf("/");
        return {
          kind: "RatLit",
          num: Number(token.raw.slice(0, slash)),
          den: Number(token.raw.slice(slash + 1, -1)),
          raw: token.raw,
          span: selfSpan(token),
        };
      }
      if (token.tokenKind === "hole")
        return { kind: "HoleExpr", name: token.value, span: selfSpan(token) };
    }
    if (toks.length === 2 && toks[0].raw === "(" && toks[1].raw === ")")
      return { kind: "UnitLit", span: selfSpan(node) };
    return { kind: "Other:" + node.kind, span: selfExprSpan(node) };
  }
  if (node.kind === "Unary") {
    const toks = tokensIn(node);
    const op = toks.find((token) => token.raw === "-" || token.raw === "!");
    const operand = firstExprChild(node);
    if (!op) return normalizeSelfOperator(operand);
    return {
      kind: "UnaryExpr",
      op: op.raw,
      operand: normalizeSelfOperator(operand),
      span: selfSpan(node),
    };
  }
  if (expressionChainKinds.has(node.kind)) {
    let acc = null;
    let op = null;
    for (const child of node.children) {
      if (child.kind === "token") {
        if (operatorTokens.has(child.raw)) op = child.raw;
        continue;
      }
      const term = normalizeSelfOperator(child);
      if (!acc) acc = term;
      else {
        acc = {
          kind: "BinaryExpr",
          op,
          left: acc,
          right: term,
          span: [acc.span[0], term.span[1]],
        };
      }
    }
    return acc;
  }
  if (node.kind === "SimpleCall" || node.kind === "QualifiedCall" || node.kind === "ParenCall")
    return normalizeSelfOperatorCall(node);
  return { kind: "Other:" + node.kind, span: selfExprSpan(node) };
}
function normalizeRefOperatorCall(node) {
  return {
    kind: node.kind,
    name: node.kind === "CallExpr" ? node.callee : node.capability,
    args: node.args.map(normalizeRefOperator),
    namedArgs: (node.namedArgs ?? []).map((arg) => ({
      name: arg.name,
      value: normalizeRefOperator(arg.value),
      span: refSpan(arg),
    })),
    span: refSpan(node),
  };
}
function normalizeRefOperator(node) {
  if (node.kind === "Ident")
    return { kind: node.kind, name: node.name, span: refSpan(node) };
  if (node.kind === "NumLit" || node.kind === "BoolLit" || node.kind === "TextLit")
    return { kind: node.kind, value: node.value, span: refSpan(node) };
  if (node.kind === "RatLit")
    return {
      kind: node.kind,
      num: node.num,
      den: node.den,
      raw: node.raw,
      span: refSpan(node),
    };
  if (node.kind === "HoleExpr")
    return { kind: node.kind, name: node.name, span: refSpan(node) };
  if (node.kind === "UnitLit") return { kind: node.kind, span: refSpan(node) };
  if (node.kind === "UnaryExpr")
    return {
      kind: node.kind,
      op: node.op,
      operand: normalizeRefOperator(node.operand),
      span: refSpan(node),
    };
  if (node.kind === "BinaryExpr")
    return {
      kind: node.kind,
      op: node.op,
      left: normalizeRefOperator(node.left),
      right: normalizeRefOperator(node.right),
      span: refSpan(node),
    };
  if (node.kind === "RangeExpr")
    return {
      kind: node.kind,
      start: normalizeRefOperator(node.start),
      end: normalizeRefOperator(node.end),
      span: refSpan(node),
    };
  if (node.kind === "PipeExpr")
    return {
      kind: node.kind,
      left: normalizeRefOperator(node.left),
      target: normalizeRefOperator(node.target),
      span: refSpan(node),
    };
  if (node.kind === "CallExpr" || node.kind === "CapCallExpr")
    return normalizeRefOperatorCall(node);
  return { kind: "Other:" + node.kind, span: refSpan(node) };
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
  const uniqueCalls = (calls) =>
    [
      ...new Map(
        calls.map((call) => [
          call.kind + ":" + call.span[0] + ":" + call.span[1],
          call,
        ]),
      ).values(),
    ];
  const selfCalls = uniqueCalls(
    ["SimpleCall", "QualifiedCall", "ParenCall"]
      .flatMap((kind) => syntaxNodes(roots, kind))
      .map(normalizeSelfCallSummary),
  ).sort((a, b) => a.span[0] - b.span[0]);
  const refCalls = uniqueCalls([
    ...astNodes(ast, "CallExpr"),
    ...astNodes(ast, "CapCallExpr"),
  ].map(normalizeRefCallSummary)).sort((a, b) => a.span[0] - b.span[0]);
  assert.deepEqual(selfCalls, refCalls, name + " calls and arguments");
  const selfUnits = syntaxNodes(roots, "Atom")
    .filter((node) => {
      const toks = tokensIn(node);
      return (
        toks.length === 2 &&
        toks[0].raw === "(" &&
        toks[1].raw === ")" &&
        node.children.every((child) => child.kind === "token")
      );
    })
    .map(selfSpan);
  assert.deepEqual(
    selfUnits,
    astNodes(ast, "UnitLit").map(refSpan),
    name + " unit literals",
  );
}
function verifyOperatorCase(name, text) {
  const result = verify("op-" + name, text);
  const fn = result.roots.find((node) => node.kind === "Function");
  const refFn = result.ast.functions[0];
  const block = direct(fn, "Block")[0];
  const selfExpr = block ? direct(block, "Expr")[0] : direct(fn, "Expr")[0];
  assert.ok(selfExpr, name + " expression body");
  assert.deepEqual(
    normalizeSelfOperator(selfExpr),
    normalizeRefOperator(refFn.body.result),
    name + " normalized operator structure",
  );
}

const dottedSource = "module art.main version \"1\"\nimport geom.shapes as g\nimport geom.lines as l";
const dotted = parseSource(dottedSource);
assert.deepEqual(outline(dotted, dottedSource).map(e => e.name),
  ["art.main", "geom.shapes", "geom.lines"]);
assert.equal(lookup(dotted, dottedSource, dottedSource.indexOf("lines")).chain[0].name, "geom.lines");

const self = verify("self", source);
// Reconstruct from the token spellings alone, without comments or source gaps.
// Insert a separator only where adjacent spellings would otherwise fuse.
const fusionOps = new Set([
  "->", "=>", "|>", "..", "++", "==", "!=", "<=", ">=", "&&", "||", "//",
]);
const isWordChar = (ch) => /[A-Za-z0-9_]/.test(ch);
function needsSeparator(previous, next) {
  const left = previous.raw.at(-1);
  const right = next.raw[0];
  if (isWordChar(left) && isWordChar(right)) return true;
  if (fusionOps.has(left + right)) return true;
  if (previous.kind === "num" && right === ".") return true;
  return false;
}
let rebuilt = "";
let previous = null;
for (const token of self.tokens) {
  if (!token.raw) continue;
  if (previous && needsSeparator(previous, token)) rebuilt += " ";
  rebuilt += token.raw;
  previous = token;
}
const replay = verify("round trip", rebuilt);
assert.deepEqual(replay.events, self.events);
assert.deepEqual(
  replay.tokens.map((t) => t.raw),
  self.tokens.map((t) => t.raw),
);
const programmeResults = new Map();
for (const f of ["score", "expression", "lexer", "branches"])
  programmeResults.set(f, verify(f, read("../" + f + ".simon")));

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

const expressionCases = [
  ["calls-named", "fn f()->num {clamp(x:2,lo:0,hi:1)}"],
  ["calls-mixed", "fn f()->num {add(1,x:2,lo:0)}"],
  ["nested-call-args", "fn f()->num {outer(inner(x:1), y:2)}"],
  ["nested-call-positional", "fn f()->num {outer(inner(x:1), 2)}"],
  ["calls-trailing-comma", "fn f()->num {add(1,x:2,)}"],
  ["calls-newline-value", "fn f()->num {add(x:\n1)}"],
  ["calls-newline-comma", "fn f()->num {add(1\n, x:2)}"],
  ["qualified-pipeline", "fn f()->num {4 |> lib.scaled_step(scale:3)}"],
  ["pipeline-chain", "fn f()->num {x |> g |> m.f(a:1) |> h(2)}"],
  ["pipeline-expr-target", "fn f()->num {x |> a + b}"],
  ["unit", "fn f()->unit {()}"],
  ["unit-newline", "fn f()->unit {(\n)}"],
  ["record-update", "fn f(x:{a:num})->{a:num} {{..x, a:1}}"],
  ["record-update-newline", "fn f(x:{a:num})->{a:num} {{..\nx, a:1}}"],
  ["paren-call", "fn f()->num {(g)(2)}"],
  ["nested-paren-call", "fn test()->num {((f))(2)}"],
  ["deep-paren-call", "fn test()->num {(((f)))(2, x:1)}"],
  ["nested-paren-newline", "fn test()->num {((f)\n)(2)}"],
  ["if-paren-call", "fn test()->num {if (f)(1) {1} else {2}}"],
  ["match-paren-call", "fn test()->num {match (g)(x) {_ => 0}}"],
  ["match-arms-no-comma", "fn f()->num {match 2 {1 => 1 _ => 0}}"],
  ["member-newline-call", "fn test(body:text)->num {f(a.\nb)}"],
  ["member-newline-crlf", "fn test()->num {f(a.\r\nb)}"],
  ["member-newline-group", "fn test()->num {(a.\nb)}"],
  ["member-newline-list", "fn test()->num {[a.\nb]}"],
  ["member-newline-record", "fn test()->num {{x:a.\nb}}"],
  ["member-newline-update", "fn test()->num {{..r, x:b.\nc}}"],
  ["member-newline-qualified-call", "fn test()->num {f(m.\ng(2))}"],
  ["member-newline-if-cond", "fn test()->num {h(if a.\nb {1} else {2})}"],
  ["member-newline-variant", "fn test()->num {h(Flash {x:a.\nb})}"],
  ["member-newline-default", "fn test(x:num = a.\nb)->num {x}"],
  ["operator-newline-record", "fn test()->num {{x:a\n+ b}}"],
  ["newline-in-group", "fn f()->num {(a\n+ b)}"],
  ["newline-in-call", "fn f()->num {h(a\n+ b)}"],
  ["newline-range-group", "fn f()->num {(a\n..b)}"],
  ["operator-after-newline", "fn f()->num {a +\nb}"],
  ["pipeline-before-newline", "fn f()->num {x\n|> g}"],
  ["pipeline-after-newline", "fn f()->num {x |>\ng}"],
  ["crlf-call", "fn f()->num {\r\n  h(1,\r\n    x:2)\r\n}"],
];
for (const [name, text] of expressionCases) verify(name, text);

const operatorCases = [
  ["precedence", "fn f(a:num,b:num,c:num)->num = a+b*c"],
  ["grouping", "fn f(a:num,b:num,c:num)->num = (a+b)*c"],
  ["left-assoc", "fn f(a:num,b:num,c:num)->num = a-b-c"],
  ["unary", "fn f(a:num,b:num)->num = -a+b"],
  ["range", "fn f(a:num,b:num)->num = a..b"],
  ["range-compare", "fn f(a:num,b:num,c:num)->num = a..b < c"],
  ["pipe-chain", "fn f(x:num)->num = x |> g |> m.f(1)"],
  ["named-tree", "fn f(x:num)->num = g(x:1+2, y:(x+3)*4)"],
];
for (const [name, text] of operatorCases) verifyOperatorCase(name, text);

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
const expressionInvalid = [
  ["fn f()->num {add(x:2, 1)}", "POSITIONAL_AFTER_NAMED"],
  ["fn f()->num {outer(a:1, inner(2))}", "POSITIONAL_AFTER_NAMED"],
  ["fn f()->num {(1+2)(3)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {f\r\n(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {a\r\n+ b}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {add(x:)}", "EXPECTED_EXPR"],
  ["fn f()->num {1(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {g()(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {a.b()(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {a.b.c(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {a..}", "MALFORMED_RANGE"],
  ["fn f()->num {a..b..c}", "CHAINED_RANGE"],
  ["fn f()->num {{a:1, ..x}}", "MULTIPLE_RECORD_BASES"],
  ["fn f()->num {{..x, ..y}}", "MULTIPLE_RECORD_BASES"],
  ["fn f()->num {{..x, a:1, ..y}}", "MULTIPLE_RECORD_BASES"],
  ["fn f()->num {{..x}}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {{..x,\n}}", "EMPTY_RECORD_UPDATE"],
  ["fn f()->num {x |>}", "EXPECTED_EXPR"],
  ["fn f()->num {x |> |> g}", "EXPECTED_EXPR"],
  ["fn f()->num {add(x\n:1)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {f\n(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {m.f\n(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {m\n.f(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {m.\nf(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {((1+2))(3)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {((m.f))(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {((g)(1))(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {((f))\n(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {((f)\n(2))}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {a.\nb}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {f(a\n.b)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {f(a.\n+ b)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {f(m\n.g(2))}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {f(m.\ng\n(2))}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {h(if a {b.\nc} else {0})}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {h(match a {_ => b.\nc})}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {m.\nF {x:a.\nb}}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {a\n+ b}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {a\n..b}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {Flash\n{level:1}}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {f // comment\n(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {f // comment\r\n(2)}", "UNEXPECTED_TOKEN"],
  ["fn f()->num {a // comment\n+ b}", "UNEXPECTED_TOKEN"],
];
for (const [text, code] of expressionInvalid) {
  assert.ok(
    parse(text, referenceLimits).diagnostics.some(
      (diagnostic) => diagnostic.code === code,
    ),
    "reference did not reject expression case " + text,
  );
  const r = parseSource(text);
  assert.equal(r.ok, false, text);
  assert.ok(r.problem && r.offset >= 0 && r.offset <= text.length);
}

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
  invalid.length + moduleInvalid.length + expressionInvalid.length,
  "negative fixtures rejected",
);
const sourceBytes = Buffer.byteLength(source, "utf8");
const combinedBootstrapBytes = Buffer.byteLength(source + "\n" + resolverSource, "utf8");
assert.ok(sourceBytes <= limits.maxSourceBytes, "bootstrap source fits maxSourceBytes");
assert.ok(combinedBootstrapBytes <= limits.maxSourceBytes, "combined bootstrap source fits maxSourceBytes");
console.log("bootstrap source", JSON.stringify({ bytes: sourceBytes, limit: limits.maxSourceBytes, headroom: limits.maxSourceBytes - sourceBytes, combinedBytes: combinedBootstrapBytes, combinedHeadroom: limits.maxSourceBytes - combinedBootstrapBytes }));

// Diagnostics: stable category/code/span/message contract, original-source rendering and refusal categories.
const diagnosticFormat = "pi-simon-006-diagnostics-v1";
const diagnosticCases = [
  {
    name: "crlf",
    source: "fn f()->num {\r\n  let x = 1 +\r\n}\r\n",
    line: 3,
    column: 1,
    category: "parser",
    code: "INVALID_SYNTAX",
    expected: "expression",
    actual: "}",
    slice: "}",
  },
  {
    name: "tabs",
    source: "fn f()->num {\n\t\tlet x = 1 + }\n",
    line: 2,
    column: 15,
    category: "parser",
    code: "INVALID_SYNTAX",
    expected: "expression",
    actual: "}",
    slice: "}",
  },
  {
    name: "emoji",
    source: 'fn f()->text {"🎵" + }\n',
    line: 1,
    column: null,
    category: "parser",
    code: "INVALID_SYNTAX",
    expected: "expression",
    actual: "}",
    slice: "}",
  },
  {
    name: "broken-escape",
    source: 'fn note()->text {"\\q"}',
    line: 1,
    column: 19,
    category: "scanner",
    code: "INVALID_ESCAPE",
    expected: "valid token",
    actual: "\\q",
    slice: "\\q",
  },
  {
    name: "missing-close",
    source: "fn f()->num {1 + 2",
    line: 1,
    column: 19,
    category: "parser",
    code: "UNEXPECTED_TOKEN",
    expected: "}",
    actual: "EOF",
    slice: "",
  },
  {
    name: "missing-bracket",
    source: "fn f()->num {[1,2}",
    line: 1,
    column: 18,
    category: "parser",
    code: "UNEXPECTED_TOKEN",
    expected: "]",
    actual: "}",
    slice: "}",
  },
  {
    name: "invalid-rational",
    source: "fn pulse()->num {1/0r}",
    line: 1,
    column: 18,
    category: "scanner",
    code: "INVALID_RATIONAL",
    expected: "valid token",
    actual: "1/0r",
    slice: "1/0r",
  },
  {
    name: "invalid-token",
    source: "fn f()->num {1 ~ 2}",
    line: 1,
    column: 16,
    category: "scanner",
    code: "INVALID_TOKEN",
    expected: "valid token",
    actual: "~",
    slice: "~",
  },
  {
    name: "unterminated-string",
    source: 'fn note()->text {"oops}',
    line: 1,
    column: 18,
    category: "scanner",
    code: "UNTERMINATED_STRING",
    expected: "valid token",
    actual: '"oops}',
    slice: '"oops}',
  },
  {
    name: "crlf-tab-escape",
    source: 'fn test()->text {\r\n\t"abc\\q"\r\n}\r\n',
    line: 2,
    column: 6,
    category: "scanner",
    code: "INVALID_ESCAPE",
    expected: "valid token",
    actual: "\\q",
    slice: "\\q",
    message: "Invalid escape sequence \\q",
  },
  {
    name: "valid-prefix-escape",
    source: 'fn test()->text {"ok\\nnext\\q"}',
    line: 1,
    column: null,
    category: "scanner",
    code: "INVALID_ESCAPE",
    expected: "valid token",
    actual: "\\q",
    slice: "\\q",
    message: "Invalid escape sequence \\q",
  },
  {
    name: "unterminated-after-escape",
    source: 'fn test()->text {"ok\\nmore',
    line: 1,
    column: 18,
    category: "scanner",
    code: "UNTERMINATED_STRING",
    expected: "valid token",
    actual: '"ok\\nmore',
    slice: '"ok\\nmore',
    message: "Unterminated string literal",
  },
  {
    name: "malformed-unicode-prefix",
    source: 'fn test()->text {"🎵ok\\n\\u12ZZ"}',
    line: 1,
    column: null,
    category: "scanner",
    code: "INVALID_UNICODE_ESCAPE",
    expected: "valid token",
    actual: "\\u12ZZ",
    slice: "\\u12ZZ",
    message: "Malformed Unicode escape \\u12ZZ",
  },
  {
    name: "trailing-operator",
    source: "fn f()->num {1 + }",
    line: 1,
    column: 18,
    category: "parser",
    code: "INVALID_SYNTAX",
    expected: "expression",
    actual: "}",
    slice: "}",
  },
  {
    name: "unsupported",
    source: "fn pulse()->num {-1/2r}",
    line: 1,
    column: 18,
    category: "unsupported",
    code: "UNSUPPORTED_SYNTAX",
    expected: "supported syntax",
    actual: "-",
    slice: "-",
  },
];
function lineAt(text, offset) {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  let lineEnd = text.indexOf("\n", lineStart);
  if (lineEnd < 0) lineEnd = text.length;
  if (lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13) lineEnd--;
  return { line, column: offset - lineStart + 1, lineStart, lineEnd, text: text.slice(lineStart, lineEnd) };
}
const seenDiagnosticCodes = new Set();
const seenDiagnosticCategories = new Set();
for (const item of diagnosticCases) {
  const original = item.source;
  const result = parseSource(original);
  assert.equal(original, item.source, item.name + " original source preserved");
  assert.equal(result.ok, false, item.name);
  assert.deepEqual(result.diagnostic, {
    code: result.code,
    category: result.category,
    start: result.start,
    end: result.end,
    expected: result.expected,
    actual: result.actual,
    message: result.message,
  }, item.name + " flat diagnostic mirror");
  assert.equal(result.category, item.category, item.name + " category");
  assert.equal(result.code, item.code, item.name + " code");
  assert.equal(result.expected, item.expected, item.name + " expected");
  assert.equal(result.actual, item.actual, item.name + " actual");
  assert.ok(Number.isInteger(result.start) && Number.isInteger(result.end), item.name + " integer span");
  assert.ok(result.start >= 0 && result.end >= result.start && result.end <= original.length, item.name + " half-open span");
  assert.equal(original.slice(result.start, result.end), item.slice, item.name + " highlighted slice");
  assert.ok(result.message.length > 0, item.name + " message");
  if (item.message !== undefined) assert.equal(result.message, item.message, item.name + " actionable message");
  const located = lineAt(original, result.start);
  assert.equal(located.line, item.line, item.name + " line");
  if (item.column !== null) assert.equal(located.column, item.column, item.name + " column");
  const rendered = formatDiagnostic(result, original, "case-" + item.name + ".simon");
  const rows = rendered.split("\n");
  assert.equal(rows.length, 3, item.name + " rendered rows");
  assert.equal(
    rows[0],
    "case-" + item.name + ".simon:" + located.line + ":" + located.column + ": " + result.category + " " + result.code + ": " + result.message,
    item.name + " rendered header",
  );
  assert.equal(rows[1], located.text, item.name + " original line");
  const caretPrefix = original.slice(located.lineStart, result.start).replace(/[^\t]/g, " ");
  const caretWidth = Math.max(1, Math.min(result.end, located.lineEnd) - Math.min(result.start, located.lineEnd));
  assert.equal(rows[2], caretPrefix + "^".repeat(caretWidth), item.name + " underline");
  assert.equal(original, item.source, item.name + " source unchanged after render");
  seenDiagnosticCodes.add(result.code);
  seenDiagnosticCategories.add(result.category);
}
const refusalSource = "fn f()->num {1}";
assert.equal(parseSource(refusalSource).ok, true, "refusal source normally accepts");
const lowFuel = parseSource(refusalSource, { maxFuel: 100 });
assert.equal(lowFuel.ok, false, "low fuel refused");
assert.equal(lowFuel.code, "FUEL_EXHAUSTED", "low fuel code");
assert.equal(lowFuel.category, "budget", "low fuel category");
assert.deepEqual([lowFuel.start, lowFuel.end], [0, 0], "low fuel span");
assert.equal(lowFuel.tokens.length, 0, "low fuel no partial tokens");
assert.equal(lowFuel.events.length, 0, "low fuel no partial events");
assert.equal(lowFuel.diagnostic.category, "budget", "low fuel nested diagnostic");
assert.equal(lowFuel.metrics.fuelLimit, 100, "low fuel measured limit");
assert.ok(formatDiagnostic(lowFuel, refusalSource, "low.simon").startsWith("low.simon:1:1: budget FUEL_EXHAUSTED:"), "low fuel CLI header");
seenDiagnosticCodes.add(lowFuel.code);
seenDiagnosticCategories.add(lowFuel.category);
const throwingOverrides = Object.defineProperty({}, "maxFuel", {
  enumerable: true,
  get() {
    throw new Error("boom");
  },
});
const internal = parseSource(refusalSource, throwingOverrides);
assert.equal(internal.ok, false, "internal error refused");
assert.equal(internal.code, "INTERNAL_ERROR", "internal code");
assert.equal(internal.category, "internal", "internal category");
assert.deepEqual([internal.start, internal.end], [0, 0], "internal span");
assert.equal(internal.tokens.length, 0, "internal no partial tokens");
assert.equal(internal.events.length, 0, "internal no partial events");
assert.ok(internal.message.includes("boom"), "internal detail");
assert.ok(formatDiagnostic(internal, refusalSource, "internal.simon").includes("internal INTERNAL_ERROR:"), "internal CLI header");
seenDiagnosticCodes.add(internal.code);
seenDiagnosticCategories.add(internal.category);

// Real CLI: human line/column/caret for CRLF/tabs and unstyled machine JSON with an EOF caret.
const cliPath = fileURLToPath(new URL("./engine.mjs", import.meta.url));
const tempDir = mkdtempSync(join(tmpdir(), "simon-006-"));
try {
  const humanSource = "fn f()->num {\r\n\t\tlet x = 1 + }\r\n";
  const humanFile = join(tempDir, "human.simon");
  writeFileSync(humanFile, humanSource);
  const humanRun = spawnSync(process.execPath, [cliPath, humanFile], { encoding: "utf8" });
  assert.equal(humanRun.status, 1, "human CLI exits nonzero");
  assert.equal(humanRun.stdout, "", "human CLI no stdout");
  assert.ok(!humanRun.stderr.includes("\x1b["), "human CLI no ANSI styling");
  const humanRows = humanRun.stderr.trimEnd().split("\n");
  assert.equal(humanRows.length, 3, "human CLI rows");
  assert.ok(humanRows[0].includes(":2:15: parser INVALID_SYNTAX: Expected expression, found }"), "human CLI header");
  assert.equal(humanRows[1], "\t\tlet x = 1 + }", "human CLI original line with tabs");
  assert.equal(humanRows[2], "\t\t" + " ".repeat(12) + "^", "human CLI tab-preserving caret");
  const unicodeSource = 'fn test()->text {\r\n\t"🎵ok\\n\\u12ZZ"\r\n}\r\n';
  const unicodeStart = unicodeSource.indexOf("\\u12ZZ");
  const unicodeFile = join(tempDir, "unicode.simon");
  writeFileSync(unicodeFile, unicodeSource);
  const unicodeHuman = spawnSync(process.execPath, [cliPath, unicodeFile], { encoding: "utf8" });
  assert.equal(unicodeHuman.status, 1, "unicode human CLI exits nonzero");
  assert.equal(unicodeHuman.stdout, "", "unicode human CLI no stdout");
  assert.ok(!unicodeHuman.stderr.includes("\x1b["), "unicode human CLI no ANSI styling");
  const unicodeRows = unicodeHuman.stderr.trimEnd().split("\n");
  assert.equal(unicodeRows.length, 3, "unicode human CLI rows");
  const unicodeLine = lineAt(unicodeSource, unicodeStart);
  assert.ok(
    unicodeRows[0].includes(":" + unicodeLine.line + ":" + unicodeLine.column + ": scanner INVALID_UNICODE_ESCAPE: Malformed Unicode escape \\u12ZZ"),
    "unicode human CLI header",
  );
  assert.equal(unicodeRows[1], unicodeLine.text, "unicode human CLI original line");
  assert.equal(
    unicodeRows[2],
    unicodeSource.slice(unicodeLine.lineStart, unicodeStart).replace(/[^\t]/g, " ") + "^".repeat(6),
    "unicode human CLI caret",
  );
  const unicodeMachine = spawnSync(process.execPath, [cliPath, unicodeFile, "--json"], { encoding: "utf8" });
  assert.equal(unicodeMachine.status, 1, "unicode machine CLI exits nonzero");
  assert.equal(unicodeMachine.stderr, "", "unicode machine CLI no human stderr");
  assert.ok(!unicodeMachine.stdout.includes("\x1b["), "unicode machine CLI no ANSI styling");
  const unicodeJson = JSON.parse(unicodeMachine.stdout);
  assert.equal(unicodeJson.code, "INVALID_UNICODE_ESCAPE", "unicode machine code");
  assert.equal(unicodeJson.category, "scanner", "unicode machine category");
  assert.deepEqual([unicodeJson.start, unicodeJson.end], [unicodeStart, unicodeStart + 6], "unicode machine span");
  assert.equal(unicodeJson.actual, "\\u12ZZ", "unicode machine actual");
  assert.equal(unicodeJson.message, "Malformed Unicode escape \\u12ZZ", "unicode machine message");
  assert.equal(unicodeSource.slice(unicodeJson.start, unicodeJson.end), "\\u12ZZ", "unicode machine slice");
  const escapeSource = 'fn test()->text {"ok\\nnext\\q"}';
  const escapeStart = escapeSource.lastIndexOf("\\q");
  const escapeFile = join(tempDir, "escape.simon");
  writeFileSync(escapeFile, escapeSource);
  const escapeMachine = spawnSync(process.execPath, [cliPath, escapeFile, "--json"], { encoding: "utf8" });
  assert.equal(escapeMachine.status, 1, "escape machine CLI exits nonzero");
  assert.equal(escapeMachine.stderr, "", "escape machine CLI no human stderr");
  const escapeJson = JSON.parse(escapeMachine.stdout);
  assert.equal(escapeJson.code, "INVALID_ESCAPE", "escape machine code");
  assert.deepEqual([escapeJson.start, escapeJson.end], [escapeStart, escapeStart + 2], "escape machine span");
  assert.equal(escapeJson.actual, "\\q", "escape machine actual");
  assert.equal(escapeSource.slice(escapeJson.start, escapeJson.end), "\\q", "escape machine slice");
  assert.equal(escapeJson.message, "Invalid escape sequence \\q", "escape machine message");
  const unterminatedSource = 'fn test()->text {"ok\\nmore';
  const unterminatedQuote = unterminatedSource.indexOf('"');
  const unterminatedFile = join(tempDir, "unterminated.simon");
  writeFileSync(unterminatedFile, unterminatedSource);
  const unterminatedMachine = spawnSync(process.execPath, [cliPath, unterminatedFile, "--json"], { encoding: "utf8" });
  assert.equal(unterminatedMachine.status, 1, "unterminated machine CLI exits nonzero");
  assert.equal(unterminatedMachine.stderr, "", "unterminated machine CLI no human stderr");
  const unterminatedJson = JSON.parse(unterminatedMachine.stdout);
  assert.equal(unterminatedJson.code, "UNTERMINATED_STRING", "unterminated machine code");
  assert.deepEqual([unterminatedJson.start, unterminatedJson.end], [unterminatedQuote, unterminatedSource.length], "unterminated machine span");
  assert.equal(unterminatedJson.actual, '"ok\\nmore', "unterminated machine actual");
  assert.equal(unterminatedJson.message, "Unterminated string literal", "unterminated machine message");
  const eofSource = "fn f()->num {1 + 2";
  const eofFile = join(tempDir, "eof.simon");
  writeFileSync(eofFile, eofSource);
  const machineRun = spawnSync(process.execPath, [cliPath, eofFile, "--json"], { encoding: "utf8" });
  assert.equal(machineRun.status, 1, "machine CLI exits nonzero");
  assert.equal(machineRun.stderr, "", "machine CLI no human stderr");
  assert.ok(!machineRun.stdout.includes("\x1b["), "machine CLI no ANSI styling");
  const machine = JSON.parse(machineRun.stdout);
  const eofHumanRun = spawnSync(process.execPath, [cliPath, eofFile], { encoding: "utf8" });
  assert.equal(eofHumanRun.status, 1, "human EOF CLI exits nonzero");
  assert.equal(eofHumanRun.stdout, "", "human EOF CLI no stdout");
  const eofHumanRows = eofHumanRun.stderr.trimEnd().split("\n");
  assert.equal(eofHumanRows.length, 3, "human EOF CLI rows");
  assert.ok(eofHumanRows[0].includes(":1:19: parser UNEXPECTED_TOKEN: Expected }, found EOF"), "human EOF CLI header");
  assert.equal(eofHumanRows[1], eofSource, "human EOF CLI original line");
  assert.equal(eofHumanRows[2], " ".repeat(eofSource.length) + "^", "human EOF visible caret");
  assert.equal(machine.ok, false, "machine result refused");
  assert.equal(machine.code, "UNEXPECTED_TOKEN", "machine code");
  assert.equal(machine.category, "parser", "machine category");
  assert.deepEqual([machine.start, machine.end], [eofSource.length, eofSource.length], "machine EOF span");
  assert.equal(machine.actual, "EOF", "machine actual EOF");
  assert.equal(machine.expected, "}", "machine expected");
  assert.deepEqual(machine.diagnostic, {
    code: machine.code,
    category: machine.category,
    start: machine.start,
    end: machine.end,
    expected: machine.expected,
    actual: machine.actual,
    message: machine.message,
  }, "machine nested diagnostic");
  const successFile = join(tempDir, "ok.simon");
  writeFileSync(successFile, "fn f()->num {1}");
  const successRun = spawnSync(process.execPath, [cliPath, successFile], { encoding: "utf8" });
  assert.equal(successRun.status, 0, "success CLI exits zero");
  assert.equal(successRun.stderr, "", "success CLI no stderr");
  assert.ok(successRun.stdout.includes("tokens,") && successRun.stdout.includes("1 declarations,"), "success CLI output preserved");
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

// Bounded deterministic mutation test and retained reduced disagreement regression.
const mutationReport = runMutations(referenceLimits);
assert.equal(mutationReport.format, mutationFormat, "mutation report format");
assert.equal(mutationReport.acceptedBase, mutationBase, "mutation accepted base");
assert.ok(mutationReport.generated <= mutationReport.maxMutations, "mutation bound");
assert.equal(mutationReport.counts.executionErrors, 0, "mutation execution errors");
assert.equal(mutationReport.counts.disagreements, 0, "mutation disagreements");
assert.equal(mutationReport.results.length, mutationReport.generated, "recorded mutation results");
assert.ok(mutationReport.seeds.every((seed) => seed.id && seed.source.length > 0), "recorded mutation seeds");
for (const seed of mutationReport.seeds) {
  assert.equal(parse(seed.source, referenceLimits).diagnostics.length, 0, "mutation seed reference accepts " + seed.id);
  assert.equal(parseSource(seed.source).ok, true, "mutation seed candidate accepts " + seed.id);
}
assert.ok(
  mutationReport.results.some((row) => row.id === "variants:82:delete" && row.expectedAcceptance && row.candidate.ok),
  "reduced optional-comma disagreement retained",
);
const mutationOrder = buildMutations().map((item) => item.id);
assert.deepEqual(buildMutations().map((item) => item.id), mutationOrder, "repeatable mutation ordering");
assert.equal(new Set(mutationOrder).size, mutationOrder.length, "unique mutation ids");

// Machine-readable comparison by path.
const comparisonCache = new Map([
  ["examples/plusplus/self/parse.simon", self.result],
  ["examples/plusplus/score.simon", programmeResults.get("score").result],
  ["examples/plusplus/branches.simon", programmeResults.get("branches").result],
  ["examples/plusplus/expression.simon", programmeResults.get("expression").result],
  ["examples/plusplus/lexer.simon", programmeResults.get("lexer").result],
]);
const comparison = buildComparison(comparisonCache);
assert.equal(comparison.format, comparisonFormat, "comparison format");
assert.equal(comparison.acceptedBase, comparisonBase, "comparison accepted base");
assert.deepEqual(comparison.counts, {
  "missed-valid": 0,
  "accepted-invalid": 0,
  agreement: 133,
  "execution-error": 0,
  "both-accept": 89,
  "both-reject": 44,
  total: 133,
}, "comparison counts");
assert.equal(comparison.nonStandaloneCount, 44, "non-standalone count");
assert.equal(comparison.paths.length, 133, "comparison paths");
assert.ok(comparison.paths.every((row) => row.role && row.path && row.verdict && row.detail), "comparison rows");
assert.ok(comparison.nonStandalone.every((row) => row.path && row.role && row.reason), "non-standalone details");
assert.ok(!comparison.nonStandalone.some((row) => row.path === "examples/generative/loom.simon"), "loom remains standalone");

// Source-linked index: outline and position lookup demonstrations on the three required examples.
const scoreText = read("../score.simon");
const branchesText = read("../branches.simon");
const scoreResult = programmeResults.get("score").result;
const branchesResult = programmeResults.get("branches").result;
for (const item of [
  { name: "self", text: source, result: { index: self.index } },
  { name: "score", text: scoreText, result: scoreResult },
  { name: "branches", text: branchesText, result: branchesResult },
]) {
  const entries = outline(item.result.index, item.text);
  assert.ok(entries.length > 3, item.name + " outline entries");
  assert.ok(entries.every((entry) => entry.name && entry.end > entry.start && entry.line > 0 && entry.column > 0), item.name + " outline fields");
  assert.ok(entries.some((entry) => entry.kind === "Function"), item.name + " outline function");
  assert.ok(formatOutline(item.result.index, item.text).split("\n").length === entries.length, item.name + " outline rendering");
}
assert.ok(outline(self.index, source).some((entry) => entry.kind === "Handler" && entry.name === "parse"), "self outline parse handler");
assert.ok(outline(self.index, source).some((entry) => entry.kind === "Function" && entry.name === "build_index"), "self outline build_index");
assert.ok(outline(scoreResult.index, scoreText).some((entry) => entry.kind === "Alias" && entry.name === "Cue"), "score outline Cue");
assert.ok(outline(scoreResult.index, scoreText).some((entry) => entry.kind === "Function" && entry.name === "readLine"), "score outline readLine");
assert.ok(outline(branchesResult.index, branchesText).some((entry) => entry.kind === "Function" && entry.name === "voice"), "branches outline voice");
assert.ok(outline(branchesResult.index, branchesText).some((entry) => entry.kind === "Handler" && entry.name === "play"), "branches outline play");
const selfLookupOffset = source.indexOf("let ts=");
const selfLookup = lookup(self.index, source, selfLookupOffset);
assert.equal(selfLookup.binding?.name, "ts", "self lookup binding");
assert.equal(selfLookup.function?.kind, "Handler", "self lookup function");
assert.equal(selfLookup.declaration?.name, "parse", "self lookup declaration");
assert.ok(selfLookup.chain.length > 2, "self lookup chain");
const scoreLookupOffset = scoreText.indexOf("let parts=");
const scoreLookup = lookup(scoreResult.index, scoreText, scoreLookupOffset);
assert.equal(scoreLookup.binding?.name, "parts", "score lookup binding");
assert.equal(scoreLookup.function?.name, "readLine", "score lookup function");
assert.equal(scoreLookup.declaration?.name, "readLine", "score lookup declaration");
const branchesLookupOffset = branchesText.indexOf("let treeInfo=");
const branchesLookup = lookup(branchesResult.index, branchesText, branchesLookupOffset);
assert.equal(branchesLookup.binding?.name, "treeInfo", "branches lookup binding");
assert.equal(branchesLookup.function?.kind, "Handler", "branches lookup function");
assert.equal(branchesLookup.declaration?.kind, "Handler", "branches lookup declaration");
assert.ok(formatLookup(branchesResult.index, branchesText, branchesLookupOffset).includes("binding: Binding treeInfo"), "branches lookup rendering");
const cliPathForIndex = fileURLToPath(new URL("./engine.mjs", import.meta.url));
const scorePath = fileURLToPath(new URL("../score.simon", import.meta.url));
const branchesPath = fileURLToPath(new URL("../branches.simon", import.meta.url));
const outlineRun = spawnSync(process.execPath, [cliPathForIndex, scorePath, "--outline"], { encoding: "utf8" });
assert.equal(outlineRun.status, 0, "outline CLI exits zero");
assert.equal(outlineRun.stderr, "", "outline CLI no stderr");
assert.ok(outlineRun.stdout.includes("Alias Cue") && outlineRun.stdout.includes("Handler parse"), "outline CLI content");
const lookupRun = spawnSync(process.execPath, [cliPathForIndex, branchesPath, "--at", String(branchesLookupOffset)], { encoding: "utf8" });
assert.equal(lookupRun.status, 0, "lookup CLI exits zero");
assert.equal(lookupRun.stderr, "", "lookup CLI no stderr");
assert.ok(lookupRun.stdout.includes("binding: Binding treeInfo") && lookupRun.stdout.includes("declaration: Handler play"), "lookup CLI content");

// Index edge cases: nested call, record field, comment gap, empty file, whitespace and EOF.
const nestedText = "fn f()->num { outer(inner(1, y:2), 3) }\n";
const nested = verify("index-nested-call", nestedText);
const nestedOffset = nestedText.indexOf("y:2") + 2;
const nestedLookup = lookup(nested.index, nestedText, nestedOffset);
assert.equal(nestedLookup.function?.name, "f", "nested call enclosing function");
assert.equal(nestedLookup.declaration?.name, "f", "nested call enclosing declaration");
assert.equal(nestedLookup.chain.filter((node) => node.kind === "SimpleCall").length, 2, "nested call chain");
assert.ok(nestedLookup.chain.some((node) => node.kind === "NamedArg"), "nested call named arg");
const recordText = "fn f(a:num)->num { let r={x:a,y:a+1} r.x }\n";
const record = verify("index-record-field", recordText);
const recordOffset = recordText.indexOf("y:a") + 1;
const recordLookup = lookup(record.index, recordText, recordOffset);
assert.equal(recordLookup.binding?.name, "r", "record field enclosing binding");
assert.equal(recordLookup.function?.name, "f", "record field enclosing function");
assert.equal(recordLookup.declaration?.name, "f", "record field enclosing declaration");
assert.ok(recordLookup.chain.some((node) => node.kind === "Member"), "record field Member node");
assert.ok(recordLookup.chain.some((node) => node.kind === "Record"), "record field Record node");
const commentText = "fn f()->num {\n  // gap comment\n  1\n}\n";
const comment = verify("index-comment-gap", commentText);
const commentLookup = lookup(comment.index, commentText, commentText.indexOf("gap comment"));
assert.equal(commentLookup.binding, null, "comment gap no binding");
assert.equal(commentLookup.function?.name, "f", "comment gap enclosing function");
assert.equal(commentLookup.declaration?.name, "f", "comment gap enclosing declaration");
assert.ok(commentLookup.chain.some((node) => node.kind === "Block"), "comment gap inside Block");
const topCommentText = "// top level gap\nfn f()->num {1}\n";
const topComment = verify("index-top-comment-gap", topCommentText);
assert.equal(lookup(topComment.index, topCommentText, topCommentText.indexOf("top level")).chain.length, 0, "top comment outside syntax");
assert.equal(lookup(topComment.index, topCommentText, 0).chain.length, 0, "leading whitespace outside syntax");
const whitespaceText = "fn f()->num { let a=1\n  2 }\n";
const whitespace = verify("index-whitespace-gap", whitespaceText);
const whitespaceOffset = whitespaceText.indexOf("\n") + 2;
const whitespaceLookup = lookup(whitespace.index, whitespaceText, whitespaceOffset);
assert.equal(whitespaceLookup.binding, null, "whitespace gap after binding");
assert.equal(whitespaceLookup.function?.name, "f", "whitespace gap function");
assert.ok(whitespaceLookup.chain.some((node) => node.kind === "Block"), "whitespace gap Block");
const empty = verify("index-empty", "");
assert.equal(empty.index.nodeCount, 0, "empty index nodes");
assert.deepEqual(outline(empty.index, ""), [], "empty outline");
assert.equal(lookup(empty.index, "", 0).chain.length, 0, "empty lookup");
const blank = verify("index-whitespace", " \n\t");
assert.equal(blank.index.nodeCount, 0, "blank index nodes");
assert.equal(lookup(blank.index, " \n\t", 0).chain.length, 0, "blank lookup leading");
assert.equal(lookup(blank.index, " \n\t", 3).chain.length, 0, "blank lookup EOF");
const eofText = "fn f()->num {1}\n";
const eofIndexed = verify("index-eof", eofText);
assert.equal(lookup(eofIndexed.index, eofText, eofText.indexOf("}")).declaration?.name, "f", "lookup before EOF");
assert.equal(lookup(eofIndexed.index, eofText, eofText.length).chain.length, 0, "EOF half-open lookup empty");
assert.equal(lookup(eofIndexed.index, eofText, eofText.length).inRange, true, "EOF inRange");
assert.deepEqual(offsetPosition(eofText, eofText.length), { line: 2, column: 1 }, "EOF position");

const scalingIndexCases = scalingSizes.map((count) => {
  const text = repeatedSource(count);
  const parsed = parseSource(text);
  assert.equal(parsed.ok, true, "scaling source accepted " + count);
  assert.equal(parsed.index.valid, true, "scaling index valid " + count);
  return {
    count,
    tokens: parsed.tokens.length - 1,
    nodes: parsed.index.nodeCount,
    roots: parsed.index.nodes.filter((node) => node.parent === -1).length,
    fuel: parsed.metrics.fuelUsed,
    allocations: parsed.metrics.allocationsUsed,
  };
});
for (const row of scalingIndexCases) {
  assert.equal(row.tokens, 25 * row.count, "scaling tokens per declaration " + row.count);
  assert.equal(row.nodes, 49 * row.count, "scaling nodes per declaration " + row.count);
  assert.equal(row.roots, row.count, "scaling roots " + row.count);
}
const fuelPerDeclaration = scalingIndexCases.map((row) => row.fuel / row.count);
assert.ok(Math.max(...fuelPerDeclaration) / Math.min(...fuelPerDeclaration) < 1.05, "scaling fuel per declaration flat");
const allocationPerDeclaration = scalingIndexCases.map((row) => row.allocations / row.count);
assert.ok(Math.max(...allocationPerDeclaration) / Math.min(...allocationPerDeclaration) < 1.05, "scaling allocations per declaration flat");

const bindingLibraries = [STD_TEXT, STD_COLLECTIONS];
const bindingAggregate = { references: 0, resolved: 0, deferred: 0, error: 0, builtin: 0, constructor: 0, typeRefs: 0, fieldLabels: 0, namedArgLabels: 0 };
function addBindingTotals(totals) {
  for (const key of Object.keys(bindingAggregate)) bindingAggregate[key] += totals[key] ?? 0;
}
function checkBindingCase(name, text, expectedValid, compareChecker = true) {
  const r = resolveSource(text);
  assert.equal(r.ok, true, name + " parses");
  const res = r.resolution;
  assert.ok(res && typeof res.valid === "boolean", name + " resolution present");
  assert.equal(res.valid, expectedValid, name + " resolution validity");
  assert.ok(res.metrics && res.metrics.fuelUsed > 0 && res.metrics.allocationsUsed > 0, name + " resolution cost");
  assert.equal(res.totals.references, res.references.length, name + " reference total");
  const categorySum = res.totals.resolved + res.totals.deferred + res.totals.error + res.totals.builtin +
    res.totals.constructor + res.totals.typeRefs + res.totals.fieldLabels + res.totals.namedArgLabels;
  assert.equal(categorySum, res.totals.references, name + " reference categories accounted");
  for (let i = 0; i < res.declarations.length; i++) {
    const d = res.declarations[i];
    assert.equal(d.id, i, name + " declaration id " + i);
    assert.ok(d.name && res.scopes.some((s) => s.id === d.scope), name + " declaration scope " + d.name);
    assert.ok(d.nameStart >= d.start && d.nameEnd <= d.end && d.nameEnd > d.nameStart, name + " declaration name span " + d.name);
    assert.equal(text.slice(d.nameStart, d.nameEnd), d.name, name + " declaration name slice " + d.name);
    if (d.duplicate) {
      assert.ok(res.errors.some((e) => e.start === d.nameStart && e.code.startsWith("DUPLICATE_")), name + " duplicate declaration error " + d.name);
    }
  }
  for (let i = 0; i < res.scopes.length; i++) {
    const s = res.scopes[i];
    assert.equal(s.id, i, name + " scope id " + i);
    assert.ok(s.parent === -1 || (s.parent >= 0 && s.parent < i), name + " scope parent " + i);
    assert.ok(s.kind && s.end >= s.start && s.endToken >= s.startToken, name + " scope fields " + i);
  }
  for (let i = 0; i < res.references.length; i++) {
    const ref = res.references[i];
    assert.equal(ref.id, i, name + " reference id " + i);
    assert.ok(ref.name && ref.role && ref.category, name + " reference fields " + i);
    assert.equal(text.slice(ref.start, ref.end), ref.name, name + " reference slice " + ref.name);
    assert.ok(ref.start >= 0 && ref.end > ref.start && ref.end <= text.length, name + " reference span " + ref.name);
    assert.ok(ref.target === -1 || res.declarations[ref.target], name + " reference target " + ref.name);
    if (ref.category === "resolved") {
      assert.ok(ref.target >= 0 && res.declarations[ref.target].name === ref.name, name + " resolved target " + ref.name);
    }
    if (ref.category === "constructor") {
      assert.ok(ref.target === -1 || res.declarations[ref.target].kind === "Constructor", name + " constructor target " + ref.name);
    }
    if (ref.category === "error") {
      assert.equal(ref.target, -1, name + " error target " + ref.name);
      assert.ok(res.errors.some((e) => e.code === ref.reason && e.start === ref.start), name + " error record " + ref.name);
    }
    if (ref.category === "deferred" || ref.category === "builtin" || ref.category === "field-label" || ref.category === "named-arg-label") {
      assert.equal(ref.target, -1, name + " non-local target " + ref.name);
    }
  }
  for (const err of res.errors) {
    assert.ok(err.code && err.message && err.name, name + " error fields");
    assert.ok(Number.isInteger(err.start) && err.end >= err.start && err.end <= text.length, name + " error span");
  }
  if (compareChecker) {
    const checked = checkPure(text, { libraries: bindingLibraries });
    assert.equal(checked.status === "valid", expectedValid, name + " checkPure acceptance");
  }
  addBindingTotals(res.totals);
  return { r, res };
}
function bindingDecl(res, name, kind, scope = undefined) {
  return res.declarations.find((d) => d.name === name && (!kind || d.kind === kind) && (scope === undefined || d.scope === scope));
}

const basicBindingText = "fn add(a:num,b:num)->num { let s = a + b s }";
const basicBinding = checkBindingCase("binding-basic", basicBindingText, true);
const addDecl = bindingDecl(basicBinding.res, "add", "Function");
const aParam = bindingDecl(basicBinding.res, "a", "Parameter");
const bParam = bindingDecl(basicBinding.res, "b", "Parameter");
const sLet = bindingDecl(basicBinding.res, "s", "Binding");
assert.equal(aParam.nameStart, basicBindingText.indexOf("a:num"), "parameter a definition offset");
assert.equal(bParam.nameStart, basicBindingText.indexOf("b:num"), "parameter b definition offset");
assert.equal(sLet.nameStart, basicBindingText.indexOf("s ="), "let s definition offset");
assert.equal(addDecl.nameStart, basicBindingText.indexOf("add"), "function add definition offset");
const sRefs = basicBinding.res.references.filter((r) => r.name === "s" && r.category === "resolved");
assert.equal(sRefs.length, 1, "basic s ref count");
assert.equal(sRefs[0].target, sLet.id, "basic s target");
assert.equal(definitionAt(basicBinding.r, sRefs[0].start).declaration.nameStart, sLet.nameStart, "basic definition lookup");

const shorthandSource = "fn mapped(x:num)->{x:num} { {x} }";
const shorthandResult = resolveSource(shorthandSource);
const shorthandUse = definitionAt(shorthandResult, shorthandSource.lastIndexOf("x"));
assert.equal(shorthandUse.reference.role, "value");
assert.equal(shorthandUse.declaration.nameStart, shorthandSource.indexOf("x:num"));
assert.equal(definitionAt(shorthandResult, shorthandSource.indexOf("{x:num}") + 1).declaration, null);

const shadowText = "fn f(x:num)->num { let x = x + 1 x }";
const shadow = checkBindingCase("binding-shadow-param-let", shadowText, true);
const shadowParam = bindingDecl(shadow.res, "x", "Parameter");
const shadowLet = bindingDecl(shadow.res, "x", "Binding");
assert.ok(shadowParam.id !== shadowLet.id, "shadow separate declarations");
assert.equal(shadowParam.nameStart, shadowText.indexOf("x:num"), "shadow param offset");
assert.equal(shadowLet.nameStart, shadowText.indexOf("x ="), "shadow let offset");
const shadowRefs = shadow.res.references.filter((r) => r.name === "x" && r.category === "resolved");
assert.equal(shadowRefs.length, 2, "shadow ref count");
assert.equal(shadowRefs[0].target, shadowParam.id, "RHS resolves pre-shadow parameter");
assert.equal(shadowRefs[1].target, shadowLet.id, "body resolves shadowing let");

const letShadowText = "fn f()->num { let x = 1 let x = x + 1 x }";
const letShadow = checkBindingCase("binding-let-shadow-let", letShadowText, true);
const letDecls = letShadow.res.declarations.filter((d) => d.name === "x" && d.kind === "Binding");
assert.equal(letDecls.length, 2, "two let x declarations");
assert.equal(letDecls[0].nameStart, letShadowText.indexOf("x ="), "first let offset");
assert.equal(letDecls[1].nameStart, letShadowText.indexOf("x = x") , "second let offset");
const letShadowRefs = letShadow.res.references.filter((r) => r.name === "x" && r.category === "resolved");
assert.equal(letShadowRefs[0].target, letDecls[0].id, "second RHS sees first let");
assert.equal(letShadowRefs[1].target, letDecls[1].id, "result sees second let");

const destructText = "fn f(p:{a:num,b:num})->num { let {a, b:y}=p a + y }";
const destruct = checkBindingCase("binding-destructured-renamed", destructText, true);
const destructA = bindingDecl(destruct.res, "a", "PatternBinding");
const destructY = bindingDecl(destruct.res, "y", "PatternBinding");
assert.equal(destructA.nameStart, destructText.indexOf("a,"), "shorthand binding a offset");
assert.equal(destructY.nameStart, destructText.indexOf("y}"), "renamed binding y offset");
assert.equal(bindingDecl(destruct.res, "b", "PatternBinding"), undefined, "field b not a binding");
assert.ok(destruct.res.references.some((r) => r.name === "b" && r.category === "field-label" && r.start === destructText.indexOf("b:y")), "renamed field b label");
assert.equal(destruct.res.references.find((r) => r.name === "a" && r.category === "resolved").target, destructA.id, "a target");
assert.equal(destruct.res.references.find((r) => r.name === "y" && r.category === "resolved").target, destructY.id, "y target");

const armText = "type C= | A {v:num} | B\nfn f(c:C)->num { match c { A {v} => v, B => 0 } }";
const arm = checkBindingCase("binding-match-arm", armText, true);
const armV = bindingDecl(arm.res, "v", "PatternBinding");
assert.equal(armV.nameStart, armText.indexOf("{v}") + 1, "arm binding offset");
assert.equal(arm.res.references.find((r) => r.name === "v" && r.category === "resolved").target, armV.id, "arm body target");
assert.ok(arm.res.scopes.some((s) => s.kind === "arm"), "arm scope recorded");

const armUnionMissingText = "type C= | A {x:num} | B\nfn f(c:C)->num { match c { A {x} | B => x } }";
const armUnionMissing = checkBindingCase("binding-match-alternative-missing-binder", armUnionMissingText, false);
const armUnionMissingChecker = checkPure(armUnionMissingText, { libraries: bindingLibraries });
assert.equal(armUnionMissingChecker.status, "invalid", "alternative missing binder checker invalid");
assert.ok(armUnionMissingChecker.diagnostics.some((d) => d.code === "UNDEFINED_IDENTIFIER" && d.message.includes("x")), "alternative missing binder checker UNDEFINED_IDENTIFIER");
const armUnionMissingPos = armUnionMissingText.lastIndexOf("x");
const armUnionMissingRef = armUnionMissing.res.references.find((r) => r.start === armUnionMissingPos);
assert.equal(armUnionMissingRef.role, "value", "alternative missing binder role");
assert.equal(armUnionMissingRef.category, "error", "alternative missing binder category");
assert.equal(armUnionMissingRef.reason, "UNBOUND_NAME", "alternative missing binder reason");
assert.equal(armUnionMissingRef.target, -1, "alternative missing binder target");
assert.ok(armUnionMissing.res.errors.some((e) => e.code === "UNBOUND_NAME" && e.start === armUnionMissingPos), "alternative missing binder error span");
assert.equal(armUnionMissing.res.references.some((r) => r.category === "resolved" && r.start === armUnionMissingPos), false, "alternative missing binder not resolved");

const armUnionDistinctText = "type C= | A {x:num} | B {y:num}\nfn f(c:C)->num { match c { A {x} | B {y} => x } }";
const armUnionDistinct = checkBindingCase("binding-match-alternative-distinct-binders", armUnionDistinctText, false);
const armUnionDistinctPos = armUnionDistinctText.lastIndexOf("x");
const armUnionDistinctRef = armUnionDistinct.res.references.find((r) => r.start === armUnionDistinctPos);
assert.equal(armUnionDistinctRef.category, "error", "distinct alternative binder category");
assert.equal(armUnionDistinctRef.reason, "UNBOUND_NAME", "distinct alternative binder reason");
assert.equal(armUnionDistinct.res.references.some((r) => r.category === "resolved" && r.start === armUnionDistinctPos), false, "distinct alternative binder not resolved");

const armUnionSharedText = "type C= | A {x:num} | B {x:num}\nfn f(c:C)->num { match c { A {x} | B {x} => x } }";
const armUnionShared = checkBindingCase("binding-match-alternative-shared-binder", armUnionSharedText, false, false);
assert.equal(checkPure(armUnionSharedText, { libraries: bindingLibraries }).status, "valid", "shared binder checker valid while resolver reports unsupported ambiguity");
const sharedBinders = armUnionShared.res.declarations.filter((d) => d.name === "x" && d.kind === "PatternBinding");
assert.equal(sharedBinders.length, 2, "shared binder declarations kept per alternative");
assert.notEqual(sharedBinders[0].id, sharedBinders[1].id, "shared binder declarations distinct");
const armUnionSharedPos = armUnionSharedText.lastIndexOf("x");
const armUnionSharedRef = armUnionShared.res.references.find((r) => r.start === armUnionSharedPos);
assert.equal(armUnionSharedRef.category, "error", "shared alternative binder category");
assert.equal(armUnionSharedRef.reason, "AMBIGUOUS_PATTERN_BINDING", "shared alternative binder reason");
assert.equal(armUnionSharedRef.target, -1, "shared alternative binder target");
assert.ok(armUnionShared.res.errors.some((e) => e.code === "AMBIGUOUS_PATTERN_BINDING" && e.start === armUnionSharedPos), "shared alternative binder explicit ambiguity error");
assert.equal(armUnionShared.res.references.some((r) => r.category === "resolved" && r.start === armUnionSharedPos), false, "shared alternative binder not silently resolved");

const armUnionOuterText = "type C= | A {x:num} | B\nfn f(c:C,x:num)->num { match c { A {x} | B => x } }";
const armUnionOuter = checkBindingCase("binding-match-alternative-outer-fallback", armUnionOuterText, false, false);
assert.equal(checkPure(armUnionOuterText, { libraries: bindingLibraries }).status, "valid", "outer fallback checker valid while resolver reports multiple targets");
const armUnionOuterPos = armUnionOuterText.lastIndexOf("x");
const armUnionOuterRef = armUnionOuter.res.references.find((r) => r.start === armUnionOuterPos);
assert.equal(armUnionOuterRef.reason, "AMBIGUOUS_PATTERN_BINDING", "outer fallback alternative ambiguity reason");
assert.equal(armUnionOuterRef.category, "error", "outer fallback alternative ambiguity category");
assert.equal(armUnionOuterRef.target, -1, "outer fallback alternative ambiguity target");

const nestedArmText = "type C=A {x:num} | B {y:num}\nfn f(c:C,d:C,x:num)->num {match c {A {x} | B {y} => match d {A {x:p} | B {y:q} => x}}}";
const nestedArm = checkBindingCase("nested-alternative-fallback", nestedArmText, false, false);
assert.equal(checkPure(nestedArmText, { libraries: bindingLibraries }).status, "valid");
const nestedUse = nestedArm.res.references.find((r) => r.start === nestedArmText.lastIndexOf("x"));
assert.equal(nestedUse.reason, "AMBIGUOUS_PATTERN_BINDING");
assert.equal(nestedUse.target, -1);
const nestedMissing = nestedArmText.replace(",x:num", "");
checkBindingCase("nested-alternative-missing", nestedMissing, false);
const nestedOuter = nestedArmText.replace("A {x} |", "A {x:z} |");
const nestedResolved = checkBindingCase("nested-alternative-same-outer", nestedOuter, true);
const nestedRef = nestedResolved.res.references.find((r) => r.start === nestedOuter.lastIndexOf("x"));
assert.equal(nestedResolved.res.declarations.find((d) => d.id === nestedRef.target).nameStart, nestedOuter.indexOf("x:num)->"));

const handlerText = "on go(e:num)->{state:num,actions:list<action>} { {state:e+1,actions:[]} }";
const handler = checkBindingCase("binding-handler-parameter", handlerText, true);
const handlerParam = bindingDecl(handler.res, "e", "Parameter");
assert.equal(handlerParam.nameStart, handlerText.indexOf("e:num"), "handler parameter offset");
assert.equal(handler.res.references.find((r) => r.name === "e" && r.category === "resolved").target, handlerParam.id, "handler parameter target");

const localFnText = "fn f()->num { g(1) } fn g(x:num)->num {x+1} fn h(xs:list<num>)->list<num> { map(xs, g) }";
const localFn = checkBindingCase("binding-local-functions-forward", localFnText, true);
const gDecl = bindingDecl(localFn.res, "g", "Function");
assert.equal(gDecl.nameStart, localFnText.indexOf("fn g") + 3, "forward function offset");
assert.equal(localFn.res.references.find((r) => r.name === "g" && r.role === "call").target, gDecl.id, "forward call target");
assert.equal(localFn.res.references.find((r) => r.name === "g" && r.role === "function-ref").target, gDecl.id, "callback function target");
assert.equal(localFn.res.references.find((r) => r.name === "map" && r.category === "builtin").target, -1, "builtin map");

const featureText = "type Cue = Off | Flash { level:num }\nfn add(a:num,b:num)->num { a + b }\nfn make(level:num)->Cue { let n = abs(level) + add(a:level, b:1) Flash { level: n } }";
const feature = checkBindingCase("binding-classification", featureText, true);
const cueType = bindingDecl(feature.res, "Cue", "Variant");
const flashCtor = bindingDecl(feature.res, "Flash", "Constructor");
const levelParam = bindingDecl(feature.res, "level", "Parameter");
assert.ok(cueType && flashCtor && levelParam, "class declarations exist");
assert.equal(feature.res.references.find((r) => r.name === "Cue" && r.role === "type").target, cueType.id, "local type target");
assert.equal(feature.res.references.find((r) => r.name === "Flash" && r.role === "constructor").target, flashCtor.id, "constructor target");
assert.equal(feature.res.references.find((r) => r.name === "abs" && r.category === "builtin").category, "builtin", "builtin classification");
assert.deepEqual(feature.res.references.filter((r) => r.category === "named-arg-label").map((r) => r.name), ["a", "b"], "named argument labels");
assert.ok(feature.res.references.some((r) => r.category === "field-label" && r.name === "level"), "field label classification");
assert.ok(feature.res.references.some((r) => r.category === "type" && r.name === "num"), "builtin type classification");

const importText = "import local.other as m\nfn f(m:num)->num { let v = m.thing(1) m }";
const imported = checkBindingCase("binding-import-deferred", importText, true, false);
assert.equal(imported.res.references.find((r) => r.name === "m.thing" && r.role === "call").category, "deferred", "qualified external call deferred");
assert.equal(imported.res.references.find((r) => r.name === "m.thing").target, -1, "external call not local");
const localMRefs = imported.res.references.filter((r) => r.name === "m" && r.category === "resolved");
assert.equal(localMRefs.length, 1, "local parameter m still resolves locally");
assert.equal(localMRefs[0].target, bindingDecl(imported.res, "m", "Parameter").id, "local m target");
assert.ok(imported.res.references.filter((r) => r.role === "import").length >= 1, "import names deferred");

const moduleBareText = "module foo.bar\nfn f()->num {bar}";
const moduleBare = checkBindingCase("binding-module-name-not-local", moduleBareText, false);
const moduleBareChecker = checkPure(moduleBareText, { libraries: bindingLibraries });
assert.equal(moduleBareChecker.status, "invalid", "module name bare checker invalid");
assert.ok(moduleBareChecker.diagnostics.some((d) => d.code === "UNDEFINED_IDENTIFIER" && d.message.includes("bar")), "module name bare checker UNDEFINED_IDENTIFIER");
const moduleBarPos = moduleBareText.lastIndexOf("bar");
const moduleBarRef = moduleBare.res.references.find((r) => r.start === moduleBarPos && r.role === "value");
assert.equal(moduleBarRef.category, "error", "module path name not deferred as value");
assert.equal(moduleBarRef.reason, "UNBOUND_NAME", "module path name value error");
assert.equal(moduleBarRef.target, -1, "module path name value target");

const importAliasBareText = "import a.b as lib\nfn f()->num {b()}";
const importAliasBare = checkBindingCase("binding-import-alias-not-module-segment", importAliasBareText, false);
const importAliasBarePos = importAliasBareText.lastIndexOf("b(");
const importAliasBareRef = importAliasBare.res.references.find((r) => r.start === importAliasBarePos && r.role === "call");
assert.equal(importAliasBareRef.category, "error", "unaliased module segment call not deferred");
assert.equal(importAliasBareRef.reason, "UNBOUND_FUNCTION", "unaliased module segment call error");

const importAliasQualifiedText = "import a.b as lib\nfn f()->num {lib.run()}";
const importAliasQualified = checkBindingCase("binding-import-alias-qualified-visible", importAliasQualifiedText, true, false);
const aliasQualifiedRef = importAliasQualified.res.references.find((r) => r.name === "lib.run" && r.role === "call");
assert.equal(aliasQualifiedRef.category, "deferred", "alias qualified call deferred");
assert.equal(aliasQualifiedRef.target, -1, "alias qualified call target");
assert.equal(importAliasQualified.res.errors.length, 0, "alias qualified call no errors");

const importAliasSegmentQualifiedText = "import a.b as lib\nfn f()->num {b.run()}";
const importAliasSegmentQualified = checkBindingCase("binding-import-alias-segment-qualified-rejected", importAliasSegmentQualifiedText, false);
const aliasSegmentRef = importAliasSegmentQualified.res.references.find((r) => r.name === "b.run" && r.role === "call");
assert.equal(aliasSegmentRef.category, "error", "unaliased module segment qualified call rejected");
assert.equal(aliasSegmentRef.reason, "UNBOUND_FUNCTION", "unaliased module segment qualified call error");

const importItemOldText = "import a.b {inc as bump}\nfn f()->num {inc(1)}";
const importItemOld = checkBindingCase("binding-import-item-old-name-rejected", importItemOldText, false);
const importItemOldPos = importItemOldText.lastIndexOf("inc(");
const importItemOldRef = importItemOld.res.references.find((r) => r.start === importItemOldPos && r.role === "call");
assert.equal(importItemOldRef.category, "error", "unselected original import item not deferred");
assert.equal(importItemOldRef.reason, "UNBOUND_FUNCTION", "unselected original import item error");

const importItemNewText = "import a.b {inc as bump}\nfn f()->num {bump(1)}";
const importItemNew = checkBindingCase("binding-import-item-alias-deferred", importItemNewText, true, false);
const importItemNewRef = importItemNew.res.references.find((r) => r.name === "bump" && r.role === "call");
assert.equal(importItemNewRef.category, "deferred", "selected import item alias deferred call");
assert.equal(importItemNewRef.target, -1, "selected import item alias target");
assert.equal(importItemNew.res.errors.length, 0, "selected import item alias no errors");

const importTypeAliasText = "import a.b {Point as P}\nfn f(p:P)->P {p}";
const importTypeAlias = checkBindingCase("binding-import-type-alias-deferred", importTypeAliasText, true, false);
const importTypeRefs = importTypeAlias.res.references.filter((r) => r.name === "P" && r.role === "type");
assert.equal(importTypeRefs.length, 2, "selected type alias references counted");
assert.ok(importTypeRefs.every((r) => r.category === "deferred" && r.target === -1), "selected type alias deferred both uses");
assert.equal(importTypeAlias.res.errors.length, 0, "selected type alias no errors");
assert.equal(bindingDecl(importTypeAlias.res, "P", "PatternBinding"), undefined, "selected type alias not a value binding");

const importOldTypeText = "import a.b {Point as P}\nfn f(p:Point)->num {p}";
const importOldType = checkBindingCase("binding-import-type-old-name-rejected", importOldTypeText, false);
const importOldTypePos = importOldTypeText.indexOf("Point", importOldTypeText.indexOf("fn"));
const importOldTypeRef = importOldType.res.references.find((r) => r.start === importOldTypePos && r.role === "type");
assert.equal(importOldTypeRef.category, "error", "unselected original type item rejected");
assert.equal(importOldTypeRef.reason, "UNBOUND_TYPE", "unselected original type item error");

const siblingText = "type C= | A {v:num} | B\nfn f(c:C)->num { match c { A {v} => v, B => v } }";
const sibling = checkBindingCase("binding-sibling-arm-leak", siblingText, false);
assert.equal(sibling.res.errors.length, 1, "sibling arm one error");
assert.equal(sibling.res.errors[0].code, "SCOPE_LEAK", "sibling arm leak code");
assert.equal(sibling.res.errors[0].name, "v", "sibling arm leak name");
assert.equal(sibling.res.errors[0].start, siblingText.lastIndexOf("v"), "sibling arm leak span");

const useBeforeText = "fn f()->num { let x = x x }";
const useBefore = checkBindingCase("binding-use-before-definition", useBeforeText, false);
assert.equal(useBefore.res.errors[0].code, "USE_BEFORE_DEFINITION", "use-before-definition code");
assert.equal(useBefore.res.errors[0].start, useBeforeText.indexOf("x x"), "use-before-definition span");

const otherParamText = "fn f(x:num)->num { x } fn g()->num { x }";
const otherParam = checkBindingCase("binding-other-function-parameter", otherParamText, false);
assert.equal(otherParam.res.errors[0].code, "SCOPE_LEAK", "other parameter leak code");
assert.equal(otherParam.res.errors[0].start, otherParamText.lastIndexOf("x"), "other parameter leak span");

const repeatedFieldText = "fn f()->{a:num} { {a:1, a:2} }";
const repeatedField = checkBindingCase("binding-repeated-field", repeatedFieldText, false);
assert.equal(repeatedField.res.errors[0].code, "DUPLICATE_FIELD", "repeated field code");
assert.equal(repeatedField.res.errors[0].start, repeatedFieldText.lastIndexOf("a:2"), "repeated field span");

const repeatedPatternFieldText = "fn f(p:{a:num})->num { match p { {a, a:x} => a } }";
const repeatedPatternField = checkBindingCase("binding-repeated-pattern-field", repeatedPatternFieldText, false);
assert.equal(repeatedPatternField.res.errors[0].code, "DUPLICATE_PATTERN_FIELD", "repeated pattern field code");
assert.equal(repeatedPatternField.res.errors[0].start, repeatedPatternFieldText.indexOf("a:x"), "repeated pattern field span");

const renamedLeakText = "fn f(p:{a:num,b:num})->num { let {a, b:y}=p b }";
const renamedLeak = checkBindingCase("binding-renamed-field-leak", renamedLeakText, false);
assert.equal(renamedLeak.res.errors[0].code, "UNBOUND_NAME", "renamed field label is not a binding");
assert.equal(renamedLeak.res.errors[0].start, renamedLeakText.lastIndexOf("b"), "renamed field leak span");

const dupParamText = "fn f(x:num, x:num)->num { x }";
const dupParam = checkBindingCase("binding-duplicate-parameter", dupParamText, false);
assert.equal(dupParam.res.errors[0].code, "DUPLICATE_PARAMETER", "duplicate parameter code");
assert.equal(dupParam.res.errors[0].start, dupParamText.lastIndexOf("x:num"), "duplicate parameter span");

const dupBindingText = "fn f(p:{a:num,b:num})->num { let {a: x, b: x}=p x }";
const dupBinding = checkBindingCase("binding-duplicate-pattern-binding", dupBindingText, false);
assert.equal(dupBinding.res.errors[0].code, "DUPLICATE_BINDING", "duplicate pattern binding code");
assert.equal(dupBinding.res.errors[0].start, dupBindingText.lastIndexOf("x}=p"), "duplicate pattern binding span");

const reservedText = "fn f()->num { let f=1 f }";
const reserved = checkBindingCase("binding-reserved-name", reservedText, false);
assert.equal(reserved.res.errors[0].code, "RESERVED_NAME", "reserved let binding code");
assert.equal(reserved.res.errors[0].start, reservedText.indexOf("f=1"), "reserved binding span");

const fnValueText = "fn inc(x:num)->num { x + 1 } fn f()->num { let g = inc 1 }";
const fnValue = checkBindingCase("binding-function-value", fnValueText, false);
assert.equal(fnValue.res.errors[0].code, "UNBOUND_NAME", "function name as value rejected");
assert.equal(fnValue.res.errors[0].start, fnValueText.indexOf("inc 1"), "function value span");

const lazyBasics = parseSource(basicBindingText);
assert.equal(lazyBasics.resolution.valid, true, "parseSource exposes lazy resolution");
assert.equal(lazyBasics.resolution.totals.references, basicBinding.res.totals.references, "lazy resolution matches eager resolution");

const qualifiedText = "type C= Off | Flash { level:num }\nfn f(c:C)->num { match c { C.Flash { level } => level, C.Off => 0 } }";
const qualified = checkBindingCase("binding-qualified-constructors", qualifiedText, true);
const qualifiedCtorRefs = qualified.res.references.filter((r) => r.role === "constructor");
assert.deepEqual(qualifiedCtorRefs.map((r) => r.name), ["C.Flash", "C.Off"], "qualified constructor names");
assert.ok(qualifiedCtorRefs.every((r) => r.category === "constructor" && r.target >= 0), "qualified constructor targets");
const scoreResolve = resolveSource(scoreText);
assert.equal(scoreResolve.ok, true, "score resolve parse");
const scoreBindings = scoreResolve.resolution;
assert.equal(scoreBindings.valid, true, "score bindings valid");
assert.equal(scoreBindings.errors.length, 0, "score binding errors");
assert.equal(scoreBindings.totals.error, 0, "score error category");
assert.equal(scoreBindings.totals.references, scoreBindings.references.length, "score references counted");
const readLineDecl = bindingDecl(scoreBindings, "readLine", "Function");
const partsDecl = bindingDecl(scoreBindings, "parts", "Binding");
const rParam = scoreBindings.declarations.filter((d) => d.name === "r" && d.kind === "Parameter").find((d) => d.start > readLineDecl.start && d.end < readLineDecl.end);
const sParam = scoreBindings.declarations.filter((d) => d.name === "s" && d.kind === "Parameter").find((d) => d.start > readLineDecl.start && d.end < readLineDecl.end);
assert.equal(readLineDecl.nameStart, scoreText.indexOf("fn readLine") + 3, "score readLine offset");
assert.equal(partsDecl.nameStart, scoreText.indexOf("parts="), "score parts offset");
assert.equal(rParam.nameStart, scoreText.indexOf("r:Report", readLineDecl.start), "score r parameter offset");
assert.equal(sParam.nameStart, scoreText.indexOf("s:text", readLineDecl.start), "score s parameter offset");
const partsRef = scoreBindings.references.find((r) => r.name === "parts" && r.category === "resolved");
const sRef = scoreBindings.references.find((r) => r.name === "s" && r.category === "resolved");
assert.equal(partsRef.target, partsDecl.id, "score parts target");
assert.equal(definitionAt(scoreResolve, partsRef.start).declaration.nameStart, partsDecl.nameStart, "score definition lookup parts");
assert.equal(sRef.target, sParam.id, "score s target");
assert.equal(definitionAt(scoreResolve, sRef.start).declaration.nameStart, sParam.nameStart, "score definition lookup s");
const stepFn = bindingDecl(scoreBindings, "step", "Function");
assert.equal(scoreBindings.references.find((r) => r.name === "step" && r.role === "function-ref").target, stepFn.id, "score callback target");
assert.equal(scoreBindings.references.find((r) => r.name === "text.fields").category, "deferred", "score external stdlib deferred");
assert.equal(scoreBindings.totals.resolved + scoreBindings.totals.deferred + scoreBindings.totals.error + scoreBindings.totals.builtin + scoreBindings.totals.constructor + scoreBindings.totals.typeRefs + scoreBindings.totals.fieldLabels + scoreBindings.totals.namedArgLabels, scoreBindings.totals.references, "score all references accounted");
addBindingTotals(scoreBindings.totals);

const selfSubsetEnd = source.indexOf("type ArgScan=");
const selfSubset = source.slice(0, selfSubsetEnd);
const selfSubsetResolve = resolveSource(selfSubset);
assert.equal(selfSubsetResolve.ok, true, "self subset parse");
const selfSubsetBindings = selfSubsetResolve.resolution;
assert.equal(selfSubsetBindings.valid, true, "self subset bindings valid");
assert.equal(selfSubsetBindings.errors.length, 0, "self subset no errors");
assert.equal(checkPure(selfSubset, { libraries: bindingLibraries }).status, "valid", "self subset checkPure valid");
const letterDecl = bindingDecl(selfSubsetBindings, "letter", "Function");
const cParam = selfSubsetBindings.declarations.filter((d) => d.name === "c" && d.kind === "Parameter").find((d) => d.start > letterDecl.start && d.end < letterDecl.end);
assert.equal(letterDecl.nameStart, selfSubset.indexOf("fn letter") + 3, "self letter offset");
assert.equal(cParam.nameStart, selfSubset.indexOf("c:text", letterDecl.start), "self c parameter offset");
const cRef = selfSubsetBindings.references.find((r) => r.name === "c" && r.category === "resolved");
assert.equal(cRef.target, cParam.id, "self c target");
assert.equal(definitionAt(selfSubsetResolve, cRef.start).declaration.nameStart, cParam.nameStart, "self definition lookup c");
const tokenTypeDecl = bindingDecl(selfSubsetBindings, "Token", "Alias");
assert.ok(selfSubsetBindings.references.some((r) => r.name === "Token" && r.role === "type" && r.target === tokenTypeDecl.id), "self type reference target");
assert.ok(selfSubsetBindings.references.some((r) => r.name === "text.contains" && r.category === "deferred"), "self external stdlib deferred");
assert.equal(selfSubsetBindings.totals.references, selfSubsetBindings.references.length, "self subset references counted");
assert.equal(selfSubsetBindings.totals.resolved + selfSubsetBindings.totals.deferred + selfSubsetBindings.totals.error + selfSubsetBindings.totals.builtin + selfSubsetBindings.totals.constructor + selfSubsetBindings.totals.typeRefs + selfSubsetBindings.totals.fieldLabels + selfSubsetBindings.totals.namedArgLabels, selfSubsetBindings.totals.references, "self subset all references accounted");
addBindingTotals(selfSubsetBindings.totals);

console.log("bindings", JSON.stringify({
  format: "pi-simon-008-bindings-v1",
  acceptedBase: "1b6b45d9dcfa364ee61f56e400f92d1a79d6b3d6",
  score: scoreBindings.totals,
  selfSubset: selfSubsetBindings.totals,
  fixtureAggregate: bindingAggregate,
}));
console.log("diagnostics", JSON.stringify({
  format: diagnosticFormat,
  acceptedBase: mutationBase,
  cases: diagnosticCases.length + 2,
  codes: [...seenDiagnosticCodes].sort(),
  categories: [...seenDiagnosticCategories].sort(),
}));
console.log("mutations", JSON.stringify({
  format: mutationFormat,
  acceptedBase: mutationReport.acceptedBase,
  generated: mutationReport.generated,
  counts: mutationReport.counts,
}));
console.log("comparison", JSON.stringify({
  format: comparisonFormat,
  acceptedBase: comparison.acceptedBase,
  counts: comparison.counts,
  nonStandalone: comparison.nonStandaloneCount,
}));
console.log("index", JSON.stringify({
  format: "pi-simon-007-index-v1",
  acceptedBase: "bfb1fdada25ba0f64124c3474441d19ee4feea31",
  selfNodes: self.index.nodeCount,
  selfValid: self.index.valid,
  selfOutline: outline(self.index, source).length,
  scoreNodes: scoreResult.index.nodeCount,
  branchesNodes: branchesResult.index.nodeCount,
}));
console.log("scaling", JSON.stringify({
  format: scalingFormat,
  acceptedBase: scalingBase,
  sizes: scalingSizes,
  nodesPerDeclaration: scalingIndexCases.map((row) => row.nodes / row.count),
  fuelPerDeclaration: fuelPerDeclaration.map((value) => Math.round(value)),
}));
