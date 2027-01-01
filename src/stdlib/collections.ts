import { DataBoundaryError } from "../core/data.js";
import {
  TYPE_NUM,
  TYPE_TEXT,
  TYPE_BOOL,
  typeList,
  typeRecord,
  typeVariant,
  type PureFnContract,
  type PureLibrary,
  type PureFnContext,
  type SimonType,
  type SimonValue,
} from "../core/types.js";

const textList = typeList(TYPE_TEXT),
  nums = typeList(TYPE_NUM);
const fail = (msg: string): never => {
  throw new DataBoundaryError("INVALID_ARGUMENT", msg);
};
const charge = (ctx: PureFnContext, s: string) => ctx.burnFuel(1 + s.length);
function room(ctx: PureFnContext, n: number) {
  if (n > ctx.limits.maxListLength)
    throw new DataBoundaryError(
      "LIST_TOO_LONG",
      "Collection exceeds maxListLength",
    );
}
function fn(
  name: string,
  summary: string,
  params: Record<string, SimonType>,
  returnType: SimonType,
  impl: PureFnContract["impl"],
): PureFnContract {
  return {
    name,
    summary,
    params: Object.entries(params).map(([name, type]) => ({ name, type })),
    returnType,
    impl,
    library: "std.collections",
    version: "1",
  };
}
// Preserve insertion order on the wire. Build a private index once per operation.
type Pair = { key: string; value: SimonValue };
function dictionary(ns: string, t: SimonType) {
  const entries = typeList(typeRecord({ key: TYPE_TEXT, value: t }));
  const opt = typeVariant(
    "<builtin>",
    "Option",
    [
      { tag: "Some", fields: [{ name: "value", type: t }] },
      { tag: "None", fields: [] },
    ],
    [t],
    "Option",
  );
  function index(raw: SimonValue, ctx: PureFnContext, replace = false) {
    const map = new Map<string, Pair>();
    ctx.alloc(1);
    for (const p of raw as readonly Pair[]) {
      charge(ctx, p.key);
      if (!replace && map.has(p.key)) fail("Duplicate key in dictionary");
      map.set(p.key, p);
    }
    return map;
  }
  function freeze(m: Map<string, Pair>, ctx: PureFnContext) {
    room(ctx, m.size);
    ctx.alloc(1);
    ctx.burnFuel(m.size + 1);
    return Object.freeze([...m.values()]);
  }
  return [
    fn(
      ns + ".from",
      "Build in insertion order. Last value wins.",
      { pairs: entries },
      entries,
      ([pairs], ctx) => freeze(index(pairs!, ctx, true), ctx),
    ),
    fn(
      ns + ".put",
      "Insert or replace without moving an existing key.",
      { pairs: entries, key: TYPE_TEXT, value: t },
      entries,
      ([pairs, key, value], ctx) => {
        const m = index(pairs!, ctx);
        charge(ctx, key as string);
        ctx.alloc(1);
        m.set(
          key as string,
          Object.freeze({ key: key as string, value: value! }),
        );
        return freeze(m, ctx);
      },
    ),
    fn(
      ns + ".remove",
      "Remove a key if present.",
      { pairs: entries, key: TYPE_TEXT },
      entries,
      ([pairs, key], ctx) => {
        const m = index(pairs!, ctx);
        charge(ctx, key as string);
        m.delete(key as string);
        return freeze(m, ctx);
      },
    ),
    fn(
      ns + ".get",
      "Look up a key without inventing a fallback.",
      { pairs: entries, key: TYPE_TEXT },
      opt,
      ([pairs, key], ctx) => {
        charge(ctx, key as string);
        const p = index(pairs!, ctx).get(key as string);
        const fields: Record<string, SimonValue> = Object.create(null);
        if (p) fields.value = p.value;
        ctx.alloc(2);
        return Object.freeze({
          __simon: "variant" as const,
          type: "Option",
          typeId: "<builtin>:Option",
          tag: p ? "Some" : "None",
          fields: Object.freeze(fields),
        });
      },
    ),
  ];
}
function unique(raw: SimonValue, ctx: PureFnContext) {
  const seen = new Set<string>();
  ctx.alloc(1);
  for (const key of raw as readonly string[]) {
    charge(ctx, key);
    seen.add(key);
  }
  return seen;
}
function ordered(s: Set<string>, ctx: PureFnContext) {
  room(ctx, s.size);
  ctx.alloc(1);
  ctx.burnFuel(1 + s.size);
  return Object.freeze([...s]);
}
const sets = [
  fn(
    "sets.from",
    "Keep the first occurrence of each text value.",
    { keys: textList },
    textList,
    ([a], c) => ordered(unique(a!, c), c),
  ),
  ...["add", "remove", "has"].map((op) =>
    fn(
      "sets." + op,
      "Ordered text set " + op + ".",
      { keys: textList, key: TYPE_TEXT },
      op === "has" ? TYPE_BOOL : textList,
      ([a, k], c) => {
        const s = unique(a!, c),
          key = k as string;
        charge(c, key);
        if (op === "has") return s.has(key);
        if (op === "add") s.add(key);
        else s.delete(key);
        return ordered(s, c);
      },
    ),
  ),
  ...["union", "intersection", "difference"].map((op) =>
    fn(
      "sets." + op,
      "Stable text set " + op + ".",
      { left: textList, right: textList },
      textList,
      ([a, b], c) => {
        const x = unique(a!, c),
          y = unique(b!, c);
        if (op === "union") {
          for (const k of y) x.add(k);
        } else
          for (const k of x)
            if (y.has(k) !== (op === "intersection")) x.delete(k);
        return ordered(x, c);
      },
    ),
  ),
];
// Child IDs must precede their parent. Traversal visits shared nodes once.
const walk = fn(
  "tree.walk",
  "Inspect a bottom-up tree or DAG. Last node is root. Return IDs in depth-first order, depths by ID and shared nodes.",
  { children: typeList(nums) },
  typeRecord({ pre: nums, post: nums, depth: nums, shared: nums }),
  ([input], ctx) => {
    const nodes = input as readonly (readonly number[])[],
      n = nodes.length;
    if (!n) fail("Missing root");
    room(ctx, n);
    ctx.alloc(8);
    ctx.burnFuel(n * 3);
    const parents = Array<number>(n).fill(0),
      depth = Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      if (i < n - 1 && !parents[i]) fail("Unreachable node " + i);
      for (const id of nodes[i]!) {
        ctx.burnFuel(2);
        if (!Number.isInteger(id) || id < 0 || id >= i)
          fail("Expected earlier child ID at node " + i);
        parents[id] = parents[id]! + 1;
        depth[id] = Math.max(depth[id]!, depth[i]! + 1);
        if (depth[id]! > ctx.limits.maxNesting)
          fail("Tree depth exceeds maxNesting");
      }
    }
    const pre: number[] = [],
      post: number[] = [],
      shared: number[] = [],
      stack = [n - 1],
      next = Array<number>(n).fill(-1);
    while (stack.length) {
      ctx.burnFuel(1);
      const id = stack[stack.length - 1]!,
        kids = nodes[id]!;
      if (next[id] === -1) {
        pre.push(id);
        next[id] = 0;
        if (parents[id]! > 1) shared.push(id);
      }
      if (next[id] === kids.length) {
        post.push(id);
        stack.pop();
        continue;
      }
      const child = kids[next[id]!]!;
      next[id] = next[id]! + 1;
      if (next[child] === -1) stack.push(child);
    }
    return Object.freeze({
      pre: Object.freeze(pre),
      post: Object.freeze(post),
      depth: Object.freeze(depth),
      shared: Object.freeze(shared),
    });
  },
);
export const STD_COLLECTIONS: PureLibrary = {
  id: "std.collections",
  version: "1",
  functions: [
    ...dictionary("dict", TYPE_TEXT),
    ...dictionary("numbers", TYPE_NUM),
    ...sets,
    walk,
  ],
};
