/**
 * Single authoritative registry of built-in combinators, list helpers, math, and text functions.
 * Used by the type checker, evaluator, callable knowledge projection, and describe() generator.
 */

import { SimonType, TYPE_BOOL, TYPE_NUM, TYPE_TEXT, typeList, typeRecord } from "./types.js";

export interface BuiltinSpec {
  readonly name: string;
  readonly category: "combinator" | "list" | "math" | "text";
  readonly arity: number;
  readonly paramNames: readonly string[];
  readonly signature: string;
  readonly summary: string;
  readonly paramTypes?: readonly SimonType[];
  readonly returnType?: SimonType;
  readonly failureReasons?: readonly string[];
  readonly inputDependentCost?: boolean;
  readonly callbackArgIndex?: number;
  readonly namedArgsUnsupportedReason?: string;
}

export const BUILTINS: readonly BuiltinSpec[] = [
  // Combinators
  { name: "map", category: "combinator", arity: 2, paramNames: ["value", "f"], signature: "map(list<A>|Option<A>|Outcome<A>, fn(A)->B) -> list<B>|Option<B>|Outcome<B>", summary: "Map list or Some/Ok, preserving None/Err", inputDependentCost: true, callbackArgIndex: 1 },
  { name: "map_ctx", category: "combinator", arity: 3, paramNames: ["value", "ctx", "f"], signature: "map_ctx(list<A>|Option<A>|Outcome<A>, C, fn(A,C)->B) -> list<B>|Option<B>|Outcome<B>", summary: "Map list or Some/Ok with context", inputDependentCost: true, callbackArgIndex: 2 },
  { name: "filter", category: "combinator", arity: 2, paramNames: ["list", "f"], signature: "filter(list<A>, fn(A) -> bool) -> list<A>", summary: "Keep predicate matches", inputDependentCost: true, callbackArgIndex: 1 },
  { name: "filter_ctx", category: "combinator", arity: 3, paramNames: ["list", "ctx", "f"], signature: "filter_ctx(list<A>, C, fn(A, C) -> bool) -> list<A>", summary: "Filter with context", inputDependentCost: true, callbackArgIndex: 2 },
  { name:"run_steps", category:"combinator", arity:3, paramNames:["limit","initial","step"], signature:"run_steps(num, S, fn(S) -> {done:bool,value:S}) -> {finished:bool,value:S,steps:num}", summary: "Stop at done or limit (maxListLength)", inputDependentCost:true, callbackArgIndex:2 },
  { name: "fold", category: "combinator", arity: 3, paramNames: ["list", "init", "f"], signature: "fold(list<A>, Acc, fn(Acc, A) -> Acc) -> Acc", summary: "Reduce left to right", inputDependentCost: true, callbackArgIndex: 2 },
  { name: "repeat", category: "combinator", arity: 2, paramNames: ["count", "value"], signature: "repeat(count: num, value: T) -> list<T>", summary: "Repeat n times (integer n >= 0)", failureReasons: ["invalid_argument", "list_size_limit"], inputDependentCost: true },
  { name: "concat", category: "combinator", arity: 2, paramNames: ["first", "second"], signature: "concat(list<T>, list<T>) -> list<T>", summary: "Join lists", failureReasons: ["list_size_limit"], inputDependentCost: true },
  { name: "flatten", category: "combinator", arity: 1, paramNames: ["lists"], signature: "flatten(list<list<T>>) -> list<T>", summary: "Flatten one level", failureReasons: ["list_size_limit"], inputDependentCost: true },
  { name: "range", category: "combinator", arity: 2, paramNames: ["start", "end"], signature: "range(start: num, end: num) -> list<num>", summary: "Integer sequence [start, end)", failureReasons: ["range_bounds", "list_size_limit"], inputDependentCost: true },
  { name: "reverse", category: "combinator", arity: 1, paramNames: ["list"], signature: "reverse(list<T>) -> list<T>", summary: "Reverse list order", inputDependentCost: true },
  { name: "slice", category: "combinator", arity: 3, paramNames: ["list", "start", "end"], signature: "slice(list<T>, start: num, end: num) -> list<T>", summary: "Half-open slice [start, end)", failureReasons: ["index_bounds"], inputDependentCost: true },
  { name: "contains", category: "combinator", arity: 2, paramNames: ["list", "value"], signature: "contains(list<T>, value: T) -> bool", summary: "Test membership", inputDependentCost: true },
  { name: "zip_with", category: "combinator", arity: 3, paramNames: ["first", "second", "f"], signature: "zip_with(list<A>, list<B>, fn(A, B) -> C) -> list<C>", summary: "Pair equal-length lists", failureReasons: ["length_mismatch"], inputDependentCost: true, callbackArgIndex: 2 },
  { name: "scan", category: "combinator", arity: 3, paramNames: ["list", "init", "f"], signature: "scan(list<A>, Acc, fn(Acc, A) -> Acc) -> list<Acc>", summary: "Prefix fold including initial value", failureReasons: ["list_size_limit"], inputDependentCost: true, callbackArgIndex: 2 },
  { name: "rotate", category: "combinator", arity: 2, paramNames: ["list", "k"], signature: "rotate(list<T>, k: num) -> list<T>", summary: "Rotate left k (negative for right)", failureReasons: ["invalid_argument"], inputDependentCost: true },
  { name: "interleave", category: "combinator", arity: 2, paramNames: ["first", "second"], signature: "interleave(list<T>, list<T>) -> list<T>", summary: "Alternate, keeping tail", failureReasons: ["list_size_limit"], inputDependentCost: true },
  { name: "cycle", category: "combinator", arity: 2, paramNames: ["list", "n"], signature: "cycle(list<T>, n: num) -> list<T>", summary: "Cycle nonempty list to length n", failureReasons: ["invalid_argument", "list_size_limit", "empty_cycle"], inputDependentCost: true },
  { name: "euclid", category: "combinator", arity: 2, paramNames: ["hits", "steps"], signature: "euclid(hits: num, steps: num) -> list<bool>", summary: "Euclidean rhythm", paramTypes: [TYPE_NUM, TYPE_NUM], returnType: typeList(TYPE_BOOL), failureReasons: ["invalid_argument", "list_size_limit"], inputDependentCost: true },
  { name: "rat", category: "math", arity: 2, paramNames: ["n", "d"], signature: "rat(n: num, d: num) -> { n: num, d: num }", summary: "Reduced safe-integer ratio, d != 0", paramTypes: [TYPE_NUM, TYPE_NUM], returnType: typeRecord({ n: TYPE_NUM, d: TYPE_NUM }), failureReasons: ["rational_domain"], inputDependentCost: true },
  { name: "hold", category: "combinator", arity: 2, paramNames: ["value", "duration"], signature: "hold(value: T, duration: { n: num, d: num }) -> { value: T, duration: { n: num, d: num } }", summary: "Pair value with positive rational duration", failureReasons: ["rational_domain"], inputDependentCost: true },
  // List access
  { name: "gather", category: "list", arity: 2, paramNames: ["list", "indices"], signature: "gather(list<T>, indices: list<num>) -> list<T>", summary: "Select zero-based indices in order with repeats", failureReasons: ["index_bounds"], inputDependentCost: true },
  { name: "len", category: "list", arity: 1, paramNames: ["list"], signature: "len(list<T>) -> num", summary: "List length" },
  { name: "at", category: "list", arity: 2, paramNames: ["list", "index"], signature: "at(list<T>, index: num) -> T", summary: "Zero-based lookup, fails outside list", failureReasons: ["index_bounds"] },
  { name: "at_or", category: "list", arity: 3, paramNames: ["list", "index", "fallback"], signature: "at_or(list<T>, index: num, fallback: T) -> T", summary: "Zero-based lookup with fallback", failureReasons: ["invalid_argument"] },
  { name: "at_opt", category: "list", arity: 2, paramNames: ["list", "index"], signature: "at_opt(list<T>, index: num) -> Option<T>", summary: "Zero-based lookup as Some or None", failureReasons: ["invalid_argument"] },
  // Option / Outcome composition
  { name: "and_then", category: "combinator", arity: 2, paramNames: ["value", "f"], signature: "and_then(Option<A>|Outcome<A>, fn(A)->Option<B>|Outcome<B>) -> Option<B>|Outcome<B>", summary: "Chain on Some/Ok only", callbackArgIndex: 1 },
  { name: "map_err", category: "combinator", arity: 2, paramNames: ["value", "f"], signature: "map_err(Outcome<T>, fn(text)->text) -> Outcome<T>", summary: "Map Err only", callbackArgIndex: 1 },
  { name: "or_else", category: "combinator", arity: 2, paramNames: ["value", "f"], signature: "or_else(Option<T>|Outcome<T>, fn()->Option<T>|fn(text)->Outcome<T>) -> Option<T>|Outcome<T>", summary: "Recover only on None/Err", callbackArgIndex: 1 },
  { name: "unwrap_or", category: "combinator", arity: 2, paramNames: ["value", "fallback"], signature: "unwrap_or(Option<T>|Outcome<T>, fallback: T) -> T", summary: "Unwrap or use eager fallback" },
  { name: "unwrap_or_else", category: "combinator", arity: 2, paramNames: ["value", "f"], signature: "unwrap_or_else(Option<T>|Outcome<T>, fn()->T|fn(text)->T) -> T", summary: "Unwrap or use lazy fallback", callbackArgIndex: 1 },
  { name: "ok_or", category: "combinator", arity: 2, paramNames: ["value", "message"], signature: "ok_or(Option<T>, message: text) -> Outcome<T>", summary: "Some to Ok, None to Err" },
  // Math
  { name: "abs", category: "math", arity: 1, paramNames: ["x"], signature: "abs(num) -> num", summary: "Absolute value", paramTypes: [TYPE_NUM], returnType: TYPE_NUM },
  { name: "min", category: "math", arity: 2, paramNames: ["a", "b"], signature: "min(num, num) -> num", summary: "Minimum", paramTypes: [TYPE_NUM, TYPE_NUM], returnType: TYPE_NUM },
  { name: "max", category: "math", arity: 2, paramNames: ["a", "b"], signature: "max(num, num) -> num", summary: "Maximum", paramTypes: [TYPE_NUM, TYPE_NUM], returnType: TYPE_NUM },
  { name: "clamp", category: "math", arity: 3, paramNames: ["x", "lo", "hi"], signature: "clamp(x: num, lo: num, hi: num) -> num", summary: "Clamp x to [lo, hi]", paramTypes: [TYPE_NUM, TYPE_NUM, TYPE_NUM], returnType: TYPE_NUM, failureReasons: ["invalid_range"] },
  { name: "floor", category: "math", arity: 1, paramNames: ["x"], signature: "floor(num) -> num", summary: "Round down", paramTypes: [TYPE_NUM], returnType: TYPE_NUM },
  { name: "ceil", category: "math", arity: 1, paramNames: ["x"], signature: "ceil(num) -> num", summary: "Round up", paramTypes: [TYPE_NUM], returnType: TYPE_NUM },
  { name: "round", category: "math", arity: 1, paramNames: ["x"], signature: "round(num) -> num", summary: "Nearest integer, ties toward +inf", paramTypes: [TYPE_NUM], returnType: TYPE_NUM },
  { name: "sqrt", category: "math", arity: 1, paramNames: ["x"], signature: "sqrt(num) -> num", summary: "Square root, x >= 0", paramTypes: [TYPE_NUM], returnType: TYPE_NUM, failureReasons: ["domain_arithmetic"] },
  { name: "sin", category: "math", arity: 1, paramNames: ["x"], signature: "sin(num) -> num", summary: "Sine (radians)", paramTypes: [TYPE_NUM], returnType: TYPE_NUM },
  { name: "cos", category: "math", arity: 1, paramNames: ["x"], signature: "cos(num) -> num", summary: "Cosine (radians)", paramTypes: [TYPE_NUM], returnType: TYPE_NUM },
  // Text
  { name: "num_to_text", category: "text", arity: 1, paramNames: ["x"], signature: "num_to_text(num) -> text", summary: "Decimal text", paramTypes: [TYPE_NUM], returnType: TYPE_TEXT },
  { name: "bool_to_text", category: "text", arity: 1, paramNames: ["x"], signature: "bool_to_text(bool) -> text", summary: "Format boolean as \"true\" or \"false\"", paramTypes: [TYPE_BOOL], returnType: TYPE_TEXT },
  { name: "str_len", category: "text", arity: 1, paramNames: ["text"], signature: "str_len(text) -> num", summary: "UTF-16 length", paramTypes: [TYPE_TEXT], returnType: TYPE_NUM },
];

export const BUILTIN_MAP: ReadonlyMap<string, BuiltinSpec> = new Map(
  BUILTINS.map((b) => [b.name, b])
);
