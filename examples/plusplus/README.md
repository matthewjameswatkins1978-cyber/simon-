# Simon++ 001A · First experiments

From the engine directory run npm run build, followed by node examples/plusplus/demo.mjs. The demo checks both SIMON programmes with an empty capability manifest and only the standard text library. It asserts that no host actions are planned.

- score.simon parses a small space-separated fixture grammar with LF or CRLF lines. It recognises colour cobalt, colour amber and flash with a finite intensity from 0 to 1. Errors discard the cue list. Argument spans use zero-based UTF-16 offsets and an exclusive end. This is a validation study, separate from POST playback.
- lexer.simon scans small single-line arithmetic expressions with decimal numbers, spaces, parentheses and four operators. The demo compares kind, spelling and offsets against the reference lexer. This is not a complete SIMON lexer. Repeated list concatenation is appropriate only for short fixtures.
- text.cursor reads one Unicode scalar. text.decimal reports success separately from value. Always check ok before using value.
- run_steps(limit, initial, step) passes immutable state to a named unary callback returning {done:bool,value:S}. Its result is {finished:bool,value:S,steps:num}. Inspired by Rust ControlFlow and Elm updates, the prototype keeps the same state type throughout. The limit is bounded by maxListLength, and each step still consumes global fuel. Zero steps returns the initial state unfinished.

The demo supplies an empty capability table directly. No host runner or registry is imported. The runtime gzip ceiling remains 48,000 bytes. The combined Core + Host authoring entry has a separate 64,000-byte ceiling. Execution limits and permissions are unchanged. Future work includes efficient token builders, module-level lexical coverage, separate completion payloads and per-function cost reports.
