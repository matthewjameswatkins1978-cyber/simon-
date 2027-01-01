# Simon++ 001A · First experiments

From the engine directory run npm run build, followed by node examples/plusplus/demo.mjs. The demo checks both SIMON programmes with an empty capability manifest and only the standard text library. It asserts that no host actions are planned.

- score.simon parses a small space- or tab-separated fixture grammar with LF or CRLF lines. It recognises colour cobalt, colour amber and flash with a finite intensity from 0 to 1. Errors discard the cue list. Argument spans use zero-based UTF-16 offsets and an exclusive end. This is a validation study, separate from POST playback.
- lexer.simon scans small single-line arithmetic expressions with decimal numbers, spaces, tabs, parentheses and four operators. The demo compares kind, spelling and offsets against the reference lexer. This is not a complete SIMON lexer. Repeated list concatenation is appropriate only for short fixtures.
- text.cursor reads one Unicode scalar. text.decimal reports success separately from value. Always check ok before using value.
- run_steps(limit, initial, step) passes immutable state to a named unary callback returning {done:bool,value:S}. Its result is {finished:bool,value:S,steps:num}. Inspired by Rust ControlFlow and Elm updates, the prototype keeps the same state type throughout. The limit is bounded by maxListLength, and each step still consumes global fuel. Zero steps returns the initial state unfinished.

The demo uses checkPure, which supplies a fresh empty capability table. No host runner or registry is imported. The runtime gzip ceiling remains 48,000 bytes. The combined Core + Host authoring entry has a separate 64,000-byte ceiling. Execution limits and permissions are unchanged. Future work includes efficient token builders, module-level lexical coverage, separate completion payloads and per-function cost reports.

## Host independence

Import checkPure and plan from simon-lang/runtime or simon-lang/core. Calling checkPure(source) needs no host registry. Optional libraries and limits can be supplied as the second argument. Only load trusted pure libraries. This API is not a sandbox for native JavaScript. Keep check(source, context) and the optional host runner for applications with real effects.

## First arithmetic parser

expression.simon takes the EOF-terminated token stream from lexer.simon. The JavaScript harness passes data between the two SIMON programmes. The parser handles binary +, -, *, / and parentheses. One step consumes a token or reduces an operator. The bound is twice the number of tokens. It evaluates directly and reports spans for syntax and division errors. Unary signs, full language grammar, malformed external token streams and tree construction are outside this example.

## Design evidence and next experiment

Go's [FieldsSeq](https://pkg.go.dev/strings#FieldsSeq) inspired whitespace handling. Rust's [CharIndices](https://doc.rust-lang.org/std/str/struct.CharIndices.html) inspired retaining positions. SIMON returns bounded immutable records with UTF-16 offsets. The arithmetic demo adapts [two-stack parsing](https://cp-algorithms.com/string/expression_parsing.html) to bounded state transitions.

Set SIMON_COSTS=1 when running the demo to reproduce the following fuel usage on sums of ones. Each stage has its own 50,000-unit ceiling.

| Terms | Lexer | Parser |
|---:|---:|---:|
| 4 | 673 | 1,318 |
| 8 | 1,401 | 2,858 |
| 16 | 3,049 | 5,938 |
| 32 | 7,113 | 12,098 |

Next, prototype bounded token collection without repeated concatenation. Compare identical token streams, fuel, peak memory and timing before adding a general collection API. The current parser's call depth remained four in these examples. Larger recursion limits would not address token copying.
