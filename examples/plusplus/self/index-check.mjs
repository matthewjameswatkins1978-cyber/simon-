import assert from "node:assert/strict";

export function verifyIndex(name, text, index, tokens, events, ast) {
  assert.ok(index && typeof index === "object", name + " index present");
  assert.equal(index.valid, true, name + " index valid");
  assert.deepEqual(index.errors, [], name + " index errors");
  assert.equal(index.root, -1, name + " root sentinel");
  const nodes = index.nodes;
  assert.ok(Array.isArray(nodes), name + " index nodes");
  assert.equal(index.nodeCount, nodes.length, name + " node count");
  assert.equal(index.tokenCount, tokens.length, name + " token count");

  let pos = 0;
  const stack = [];
  const opened = [];
  for (const event of events) {
    assert.equal(event.index, pos, name + " event index");
    if (event.name === "token") {
      pos++;
      continue;
    }
    if (event.name === "close") {
      const open = stack.pop();
      assert.ok(open, name + " balanced close event");
      open.endToken = event.index;
      open.end = tokens[event.index - 1].end;
      continue;
    }
    const open = {
      kind: event.name,
      startToken: event.index,
      start: tokens[event.index].start,
      depth: stack.length,
    };
    stack.push(open);
    opened.push(open);
  }
  assert.equal(pos, tokens.length, name + " event token coverage");
  assert.equal(stack.length, 0, name + " event stack balance");
  assert.equal(opened.length, nodes.length, name + " index matches event nodes");

  const byId = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const open = opened[i];
    assert.equal(node.id, i, name + " dense unique id " + i);
    assert.equal(node.kind, open.kind, name + " kind " + i);
    assert.equal(node.depth, open.depth, name + " depth " + i);
    assert.equal(node.startToken, open.startToken, name + " start token " + i);
    assert.equal(node.endToken, open.endToken, name + " end token " + i);
    assert.equal(node.tokenStart, node.startToken, name + " tokenStart alias " + i);
    assert.equal(node.tokenEnd, node.endToken, name + " tokenEnd alias " + i);
    assert.equal(node.start, open.start, name + " source start " + i);
    assert.equal(node.end, open.end, name + " source end " + i);
    assert.equal(node.order, node.childOrder, name + " order alias " + i);
    assert.ok(
      Number.isInteger(node.parent) && node.parent >= -1 && node.parent < i,
      name + " parent precedes child " + i,
    );
    assert.ok(
      node.startToken >= 0 &&
        node.endToken > node.startToken &&
        node.endToken <= tokens.length - 1 &&
        node.start >= 0 &&
        node.end >= node.start &&
        node.end <= text.length,
      name + " valid intervals " + i,
    );
    assert.ok(!byId.has(node.id), name + " unique id " + i);
    byId.set(node.id, node);
  }

  const childrenByParent = new Map();
  for (const node of nodes) {
    if (node.parent === -1) {
      assert.equal(node.depth, 0, name + " root depth " + node.id);
    } else {
      const parent = byId.get(node.parent);
      assert.ok(parent, name + " parent exists " + node.id);
      assert.equal(node.depth, parent.depth + 1, name + " parent depth " + node.id);
      assert.ok(
        node.startToken >= parent.startToken &&
          node.endToken <= parent.endToken &&
          node.start >= parent.start &&
          node.end <= parent.end,
        name + " child containment " + node.id,
      );
    }
    if (!childrenByParent.has(node.parent)) childrenByParent.set(node.parent, []);
    childrenByParent.get(node.parent).push(node);
  }
  for (const [parent, children] of childrenByParent) {
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      assert.equal(child.order, i, name + " ordered siblings order " + parent + "/" + i);
      assert.equal(child.childOrder, i, name + " ordered siblings childOrder " + parent + "/" + i);
      if (i > 0) {
        assert.ok(
          child.startToken >= children[i - 1].endToken,
          name + " ordered sibling token coverage " + parent + "/" + i,
        );
      }
    }
  }
  const roots = childrenByParent.get(-1) ?? [];
  let coverage = 0;
  for (let i = 0; i < roots.length; i++) {
    assert.equal(roots[i].order, i, name + " root child order");
    assert.equal(roots[i].startToken, coverage, name + " root coverage start");
    assert.ok(roots[i].endToken > roots[i].startToken, name + " root coverage nonempty");
    coverage = roots[i].endToken;
  }
  assert.equal(coverage, tokens.length - 1, name + " exact significant-token coverage");

  const nameTokens = new Set(tokens.slice(0, -1).map((token) => token.start + ":" + token.end));
  for (const node of nodes) {
    if (node.nameStart < 0) continue;
    assert.ok(node.nameEnd > node.nameStart, name + " name start/end " + node.id);
    assert.ok(
      node.nameStart >= node.start && node.nameEnd <= node.end,
      name + " name contained in declaration span " + node.id,
    );
    assert.ok(
      nameTokens.has(node.nameStart + ":" + node.nameEnd),
      name + " name aligned to token " + node.id,
    );
  }

  const declarationKinds = new Set(["Alias", "Variant", "Function", "Handler"]);
  const referenceDecls = [
    ...(ast.typeAliases ?? []).map((decl) => ["Alias", decl.name, decl]),
    ...(ast.variants ?? []).map((decl) => ["Variant", decl.name, decl]),
    ...(ast.functions ?? []).map((decl) => ["Function", decl.name, decl]),
    ...(ast.handlers ?? []).map((decl) => ["Handler", decl.event ?? decl.name, decl]),
  ]
    .map(([kind, declName, decl]) => ({
      kind,
      name: declName,
      exported: Boolean(decl.exported),
      span: [decl.span.start, decl.span.end],
    }))
    .sort((a, b) => a.span[0] - b.span[0] || a.span[1] - b.span[1]);
  const indexedDecls = nodes.filter((node) => declarationKinds.has(node.kind));
  assert.equal(indexedDecls.length, referenceDecls.length, name + " declaration count");
  for (let i = 0; i < referenceDecls.length; i++) {
    const expected = referenceDecls[i];
    const node = indexedDecls[i];
    assert.equal(node.kind, expected.kind, name + " declaration kind " + i);
    assert.deepEqual([node.start, node.end], expected.span, name + " declaration span " + i);
    assert.equal(text.slice(node.nameStart, node.nameEnd), expected.name, name + " declaration name span " + i);
    assert.ok(node.nameStart > node.start, name + " declaration name narrower than span " + i);
    const parent = node.parent === -1 ? null : byId.get(node.parent);
    assert.equal(Boolean(parent && parent.kind === "Export"), expected.exported, name + " declaration export nesting " + i);
    if (parent) {
      assert.equal(parent.parent, -1, name + " export wrapper at root " + i);
      assert.equal(parent.kind, "Export", name + " export wrapper kind " + i);
    }
  }

  const refVariants = [...(ast.variants ?? [])].sort((a, b) => a.span.start - b.span.start);
  for (const variant of refVariants) {
    const variantNode = nodes.find(
      (node) => node.kind === "Variant" && node.start === variant.span.start && node.end === variant.span.end,
    );
    assert.ok(variantNode, name + " indexed variant " + variant.name);
    const ctors = nodes.filter((node) => node.parent === variantNode.id && node.kind === "Constructor");
    assert.equal(ctors.length, variant.constructors.length, name + " variant constructor nesting " + variant.name);
    for (let i = 0; i < variant.constructors.length; i++) {
      const expected = variant.constructors[i];
      const ctor = ctors[i];
      assert.equal(text.slice(ctor.nameStart, ctor.nameEnd), expected.tag, name + " constructor tag " + variant.name + "/" + i);
      assert.deepEqual([ctor.start, ctor.end], [expected.span.start, expected.span.end], name + " constructor span");
      const fields = nodes.filter((node) => node.parent === ctor.id && node.kind === "Field");
      assert.equal(fields.length, expected.fields.length, name + " constructor field nesting");
      for (let j = 0; j < expected.fields.length; j++) {
        assert.equal(text.slice(fields[j].nameStart, fields[j].nameEnd), expected.fields[j].name, name + " field name");
        assert.deepEqual([fields[j].start, fields[j].end], [expected.fields[j].span.start, expected.fields[j].span.end], name + " field span");
      }
    }
  }
}
