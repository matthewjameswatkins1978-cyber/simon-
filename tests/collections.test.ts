import test from "node:test";
import assert from "node:assert/strict";
import { checkPure, plan } from "../src/runtime.js";
import { STD_COLLECTIONS } from "../src/stdlib/collections.js";

function run(source: string, depth?: number, limits = {}) {
  const c = checkPure(source, {
    libraries: [STD_COLLECTIONS],
    recursionDepth: depth,
  });
  assert.equal(c.status, "valid", JSON.stringify(c.diagnostics));
  return plan(c, "go", {}, null, limits);
}
function expr(body: string, type: string = "num") {
  return (
    "on go()->{state:" +
    type +
    ",actions:list<action>} { {state:" +
    body +
    ",actions:[]} }"
  );
}
function value(body: string, type = "num") {
  const p = run(expr(body, type));
  assert.ok(p.ok, JSON.stringify(p));
  return JSON.parse(JSON.stringify(p.state));
}
test("builder emits in order, includes final step and enforces output bounds", () => {
  const code =
    "fn next(x:num)->{value:num,done:bool,emit:list<num>} { {value:x+1,done:x==2,emit:[x,x]} } " +
    expr("collect_steps(4,0,next).items", "list<num>");
  const p = run(code);
  assert.ok(p.ok);
  assert.deepEqual(p.state, [0, 0, 1, 1, 2, 2]);
  assert.equal(run(code, undefined, { maxListLength: 4 }).ok, false);
  assert.equal(run(code.replace("4,0,next", "0,0,next")).ok, true);
  assert.equal(
    checkPure(
      code
        .replace("emit:list<num>", "emit:num")
        .replace("emit:[x,x]", "emit:x"),
    ).status,
    "invalid",
  );
});
test("keyed values preserve option identity and handle missing values", () => {
  assert.equal(value('unwrap_or(numbers.get([{key:"a",value:0}],"a"),9)'), 0);
  assert.equal(value('unwrap_or(numbers.get([{key:"a",value:0}],"b"),9)'), 9);
  assert.equal(
    value(
      'unwrap_or(dict.get(dict.from([{key:"a",value:"one"},{key:"a",value:"two"}]),"a"),"none")',
      "text",
    ),
    "two",
  );
  assert.equal(
    value('len(dict.remove(dict.put([{key:"a",value:"one"}],"b","two"),"a"))'),
    1,
  );
  assert.equal(
    value(
      'unwrap_or(dict.get([{key:"__proto__",value:"ok"}],"__proto__"),"")',
      "text",
    ),
    "ok",
  );
  assert.equal(
    run(expr('len(dict.remove([{key:"x",value:"a"},{key:"x",value:"b"}],"x"))'))
      .ok,
    false,
  );
});
test("set operations preserve first insertion order", () => {
  for (const [op, want] of [
    ["union", ["b", "a", "c"]],
    ["difference", ["b"]],
    ["intersection", ["a"]],
  ] as const)
    assert.deepEqual(
      value("sets." + op + '(["b","a","b"],["a","c"])', "list<text>"),
      want,
    );
  assert.deepEqual(
    value(
      'sets.remove(sets.add(sets.from(["b","a","b"]),"c"),"a")',
      "list<text>",
    ),
    ["b", "c"],
  );
  assert.equal(value('sets.has(["a"],"a")', "bool"), true);
});
test("indexed trees visit shared nodes once and reject invalid edges", () => {
  const graph = "tree.walk([[],[0],[0],[1,2]])";
  for (const [field, want] of [
    ["pre", [3, 1, 0, 2]],
    ["post", [0, 1, 2, 3]],
    ["shared", [0]],
    ["depth", [2, 1, 1, 0]],
  ] as const)
    assert.deepEqual(value(graph + "." + field, "list<num>"), want);
  for (const bad of [
    "[[0]]",
    "[[],[]]",
    "[[],[0.5]]",
    "[[],[-1]]",
    "[[1],[0]]",
  ])
    assert.equal(
      run(expr("tree.walk(" + bad + ").pre", "list<num>")).ok,
      false,
    );
});
test("grouped patterns check every branch", () => {
  assert.equal(value("match 2 {1 | 2 => 9, _ => 0}"), 9);
  assert.equal(
    checkPure(expr('match 2 {1 | "b" => 9, _ => 0}')).status,
    "invalid",
  );
});
test("recursion is opt in, bounded and cannot be enabled for mutual cycles", () => {
  const source =
    "fn fact(x:num)->num { if x==0 {1} else {x*fact(x-1)} } " + expr("fact(4)");
  assert.equal(checkPure(source).status, "invalid");
  const p = run(source, 5);
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.state, 24);
  const refused = run(source, 4, { maxCallDepth: 10000 });
  assert.equal(refused.ok, false);
  assert.match(JSON.stringify(refused), /CALL_DEPTH_EXCEEDED/);
  assert.equal(run(source, 5, { maxFuel: 5 }).ok, false);
  assert.equal(checkPure(source, { recursionDepth: 33 }).status, "invalid");
  assert.equal(
    checkPure("fn a()->num {b()} fn b()->num {a()} " + expr("a()"), {
      recursionDepth: 5,
    }).status,
    "invalid",
  );
});
