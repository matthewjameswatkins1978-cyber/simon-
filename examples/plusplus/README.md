# Simon++ 001A · First experiments

From the engine directory run npm run build, followed by node examples/plusplus/demo.mjs. The demo checks both SIMON programmes with an empty capability manifest and only the standard text library. It asserts that no host actions are planned.

- score.simon parses a small space- or tab-separated fixture grammar with LF or CRLF lines. It recognises colour cobalt, colour amber and flash with a finite intensity from 0 to 1. Errors discard the cue list. Argument spans use zero-based UTF-16 offsets and an exclusive end. This is a validation study, separate from POST playback.
- lexer.simon scans small single-line arithmetic expressions with decimal numbers, spaces, tabs, parentheses and four operators. The demo compares kind, spelling and offsets against the reference lexer. This is not a complete SIMON lexer. The lexer uses collect_steps to build the token stream.
- text.cursor reads one Unicode scalar. text.decimal reports success separately from value. Always check ok before using value.
- run_steps(limit, initial, step) passes immutable state to a named unary callback returning {done:bool,value:S}. Its result is {finished:bool,value:S,steps:num}. Inspired by Rust ControlFlow and Elm updates, the prototype keeps the same state type throughout. The limit is bounded by maxListLength, and each step still consumes global fuel. Zero steps returns the initial state unfinished.

The demo uses checkPure, which supplies a fresh empty capability table. No host runner or registry is imported. The runtime gzip ceiling remains 48,000 bytes. The combined Core + Host authoring entry has a separate 64,000-byte ceiling. Execution limits and permissions are unchanged. Future work includes efficient token builders, module-level lexical coverage, separate completion payloads and per-function cost reports.

## Host independence

Import checkPure and plan from simon-lang/runtime or simon-lang/core. Calling checkPure(source) needs no host registry. Optional libraries and limits can be supplied as the second argument. Only load trusted pure libraries. This API is not a sandbox for native JavaScript. Keep check(source, context) and the optional host runner for applications with real effects.

## First arithmetic parser

expression.simon takes the EOF-terminated token stream from lexer.simon. The JavaScript harness passes data between the two SIMON programmes. The parser handles binary +, -, *, / and parentheses. One step consumes a token or reduces an operator. The bound is twice the number of tokens. It evaluates directly and reports spans for syntax and division errors. Unary signs, full language grammar, malformed external token streams and tree construction are outside this example.

## Design evidence and next experiment

Go's [FieldsSeq](https://pkg.go.dev/strings#FieldsSeq) inspired whitespace handling. Rust's [CharIndices](https://doc.rust-lang.org/std/str/struct.CharIndices.html) inspired retaining positions. SIMON returns bounded immutable records with UTF-16 offsets. The arithmetic demo adapts [two-stack parsing](https://cp-algorithms.com/string/expression_parsing.html) to bounded state transitions.

## Collections and branching

From the engine directory run npm run build, node examples/plusplus/demo.mjs and node examples/plusplus/compare.mjs. Add --compare to the last command in a checkout containing commit 3bf837e to measure both lexer versions.

**collect_steps(limit, initial, step)** follows run_steps. Each callback returns {done, value, emit}. Emit is a list of zero or more items. The result contains {finished, value, steps, items}. Emissions from the final step are included. A step limit can return unfinished work. A list, fuel or allocation violation refuses the plan. Only the final frozen list escapes the evaluator. See lexer.simon and score.simon for two independent uses. The score reader discards all earlier cues on a bad row.

**Grouped patterns** let one body handle several cases. For example, match k { "STAR" | "SLASH" => 2, _ => 0 }. Each pattern is checked independently with its own bindings. The parser expands these into ordinary arms with separate node IDs. Expanded bodies count towards the syntax budget and formatting can separate the arms.

**Ordered collections** are optional. Import STD_COLLECTIONS from simon-lang/std and pass it in the libraries array to checkPure. No extra host permissions are needed.

- dict stores text values and numbers stores numeric values. Both take exact text keys. Use from, put, get and remove. The representation is a list of {key,value} records. Use len for size. Building with from keeps the first position and last value. Other operations reject duplicate input keys. A missing get returns None, while a stored zero returns Some(0). Key strings never become object properties.
- sets supports from, add, remove, has, union, intersection and difference on text lists. Insertion order is stable. All operations return immutable values. The list representation is simple to exchange but indexing is rebuilt per operation. Prefer bulk construction over repeated updates on large inputs.
- tree.walk takes a nonempty list of child-ID lists. Each child must precede its parent. The final node is the root. All nodes must be reachable. The result includes pre and post order, maximum depth by ID, and shared IDs. Shared nodes are visited once. Traversal uses a work stack and respects maxNesting. Keep payloads in a parallel array.

**Direct recursion** requires explicit opt-in through checkPure(source, {recursionDepth: 12, libraries: [STD_COLLECTIONS]}). Only single programmes without granted host capabilities can opt in. Choose an integer from 1 through 32. The ceiling applies to the whole active call chain, including helpers. Smaller host limits still win. Mutual recursion remains forbidden. This is bounded evaluation using existing call frames, without tail-call optimisation.

**branches.simon** generates a phrase with a pitch, velocity and colour per branch. compare.mjs checks that deeper notes get quieter and that the palette keeps the first appearance of each colour. No audio device is needed.

## Measurements

Fuel is deterministic accounting, not elapsed time. Each lexer produced identical output on sums of ones. The timing columns are medians from one local Windows run (11 alternating batches of eight after four warm-ups). Small differences can be noise.

| Terms | Old fuel | Builder fuel | Old ms | Builder ms |
|---:|---:|---:|---:|---:|
| 4 | 673 | 635 | 0.257 | 0.280 |
| 8 | 1,401 | 1,263 | 0.641 | 0.635 |
| 16 | 3,049 | 2,519 | 1.189 | 1.195 |
| 32 | 7,113 | 5,031 | 2.130 | 2.017 |
| 64 | 18,313 | 10,055 | 3.876 | 3.815 |

The 32-term lexer used 517 tracked allocations in both versions. Peak heap use was not measured. The parser used 10,865 fuel on that input after grouping the operator patterns.
