# Simon++ · Useful language improvements on the way to self-hosting

**SIMON-PLUS-001 · Design proposal · 1 January 2027**
Baseline SIMON f76082c · [Language guide](https://github.com/matthewjameswatkins1978-cyber/simon/blob/f76082cbebce0f62e2268d3ec21d0204cd032392/docs/LANGUAGE_GUIDE.md) · [Club 27 reference](https://github.com/matthewjameswatkins1978-cyber/simon/blob/f76082cbebce0f62e2268d3ec21d0204cd032392/examples/club27/README.md)

## Decision

Start with a practical test. Can a SIMON programme read a small score, tell an artist precisely where a mistake occurred and turn valid instructions into an inspectable sequence of cues? The same operations let a future SIMON lexer read its own source. Deliver that capability first.

Simon++ is the development name for improvements to SIMON. Keep the existing language, .simon files, publisher and Baby libraries. Each release must solve a current creative or engineering problem even if self-hosting stops there. This document proposes work only. All new API names and examples are provisional.

## What success means

| Milestone | Demonstration | What it establishes |
|---|---|---|
| Useful now | Parse and validate a POST score in SIMON, with exact error locations | Text, collections, bounded control and diagnostics work together |
| Creative reach | Draw and inspect a branching construction, then reuse the traversal for a musical phrase | Hierarchical data is affordable and safe |
| Front end | A SIMON programme tokenises, parses and checks a versioned SIMON subset | The language can describe its own syntax and semantics |
| Interpreter | A SIMON evaluator runs that subset and produces the same values, plans and refusals as the reference | Self-interpretation of the declared subset |
| Self-hosting | A SIMON compiler builds its own complete source, and its output rebuilds it reproducibly | A self-hosted compiler for the supported language version |

The current TypeScript checker, evaluator and planner remain the reference. An interpreter alone does not establish compiler self-hosting. The compiler need not produce native code. A small portable execution target is a later design decision.

## Constraints that apply to every release

- Preserve deterministic evaluation, static checking, immutable values, zero mandatory runtime dependencies and browser/Node parity. Keep the existing reader limits and permissions.
- Keep effects under host control. Source, modules and bytes arrive as data. Planning never performs I/O. The host revalidates the whole action plan before the first effect. Running a compiler grants no authority to execute the result.
- Extend the existing builtin and library contracts. Derive signatures, examples, descriptions, limits and diagnostics from the same definitions that the evaluator uses. Every new callable needs an executable example and a failing boundary case.
- Keep existing defaults, module identity, variant identity, equality and publishing receipts compatible. Version any new wire representation. Old readers must reject unsupported requirements before playback. Baked SVG and HTML remain usable independently of authoring features.
- Prefer library functions when existing types and evaluator hooks suffice. Add syntax only after a real programme shows where the library approach fails.

## Release 0 · Measure the baseline and ship small wins

**First changes.** Add an authoring report to the existing check and render workflow. Show the active profile, current usage, ceilings, first exhausted resource and source span where available. Include per-module totals and identify the most expensive function or layer when tracing is enabled. Mark estimates explicitly. Trace collection has its own ceiling.

**Reuse.** Start with core budget accounting, source spans, structured diagnostics, module summaries, print discovery and existing plate receipts. Keep normal execution free of full traces. Add deterministic fixture replay with source digest, language version, input, seed if used, expected value or diagnostic, and resource counts.

**Baseline measurements.** Record the existing tests and benchmarks on a named machine and runtime. Capture cold and warm times, peak memory, fuel, allocations and output size for Club 27, a POST cue sequence, a small module graph and a malformed file. Save the exact inputs. Never represent an estimate as a measurement.

**Exit test.** A user can identify the offending expression in a deliberately over-budget drawing. With tracing disabled, the original drawing, score and published interactive states retain their behaviour. A repeated run produces identical deterministic report fields.

## Release 1 · Text, bounded iteration and useful collections

### 1A · Source text and diagnostics

Extend the current text library. Preserve the UTF-16 offsets used by text.slice. Add a cursor that returns a complete Unicode scalar and the next valid offset, or an explicit end-of-input value. Never split a surrogate pair. Store half-open spans with module identity. Document conversion to human-facing line and column numbers, including tabs and CRLF.

Supply bounded prefix matching at an offset, find-from, character classification, strict numeric parsing with an error span, and efficient joining of fragments. Reuse the reference lexer’s identifier and numeric rules. Keep parsing independent of host locale. Preserve text.parse_num_or for deliberate fallback. A failed strict parse must never silently become zero.

**Exit test.** Empty input, CRLF, non-BMP characters, malformed numbers, truncated strings and invalid offsets all have fixtures. Scanning twice as much plain text takes approximately twice the charged work. Scanning must not repeatedly copy the unconsumed suffix.

### 1B · Bounded state transitions

Try a typed combinator before adding a loop keyword. Existing repeat constructs a list. This operation updates a state, can finish early and need not allocate a list of steps.

Proposed semantics in pseudocode

    run_steps(limit, initial, step)
    step(state) -> Continue(next_state) | Done(result)
    run_steps -> Finished(result, steps) | StepLimit(last_state, steps)

The limit must be a non-negative integer within the host ceiling. Zero invokes no callback. Done on the final permitted step succeeds. Charge every callback and all nested work. Global fuel exhaustion stays a hard refusal. The programme cannot catch it and restart the budget. Reuse existing callback and purity checks, including transitive imported calls.

**Uses.** Token scanning, finding the next cue, convergence tests, contour tracing and event processing. Test zero steps, early completion, exact completion, non-progress, nested limits and an expensive imported callback.

### 1C · Tables, sets and efficient sequences

Begin with immutable text-keyed maps and sets. Lookup returns an option. Define insert, replace, remove, membership, size and ordered iteration. Use exact text equality and insertion order. Replacement preserves position. Removal followed by insertion appends. Make duplicate handling explicit when constructing a table from pairs. No implicit Unicode normalisation or locale sorting.

Use persistent updates or an internal bounded builder to avoid copying an entire collection per token. Expose only immutable results. Add indexed replacement, append, push and optional pop where measurements justify them. Test empty collections, duplicate keys, missing values, unusual keys such as __proto__, old-value preservation, serialisation, deterministic iteration and growth limits. Charge for key length and materialised output.

**Language dependency.** Audit the existing Option and Outcome special cases before introducing more generic types. Reuse canonical type identities across modules. Start with typed library contracts. Defer unrestricted user-defined generics until at least two real clients require them.

### Release 1 demonstration · The Score

Use this deliberately small fixture grammar for testing. It does not change POST’s saved score format.

    0   colour cobalt
    4   flash 0.7
    12  colour amber

Accept a non-negative integer beat, a known command and one argument. Preserve source order at equal beats. Validate intensity in [0,1]. Return three typed cues with spans. Changing 0.7 to 1.2 must identify line 2 and highlight only the bad argument. An unknown colour suggests a known entry. Invalid input produces no actionable plan. Loading and validation happen away from the real-time playback thread.

**Parallel engineering proof.** Tokenise a SIMON arithmetic expression, then a complete small .simon module. Compare token kind, spelling, value and span with src/core/lexer.ts. Keep the fixture parser and lexer written in SIMON. No host function may parse the entire input on their behalf.

## Release 2 · Trees, graphs and safe traversal

### 2A · Start with indexed nodes

Represent a syntax tree, drawing or score as an immutable sequence of tagged nodes with child indices and a root index. Build bottom-up, requiring children to exist before their parent. Validate indices, root reachability, depth, total edges and shared subtrees. Keep cyclic graphs such as feedback patches separate, with explicit visited sets and step limits.

Use Release 1 stacks to implement preorder and postorder traversal. Compare code size, charged work and diagnostic clarity against the existing flat representation. This is enough to prototype a parser without changing recursive type rules.

### 2B · Finite recursive variants

If the indexed representation obscures ordinary artwork or error messages, allow directly recursive tagged variants with a finite base case. Example shape, in pseudocode

    Drawing = Stroke(points) | Group(list<Drawing>) | Transform(matrix, Drawing)

Start with direct, strictly positive recursion. Keep unrestricted recursive aliases and mutually recursive declarations out of the first change. Reject cyclic runtime objects at the host boundary. Bound depth, expanded size and traversal work independently. Require equality, formatting, serialisation, type display and exhaustiveness checking to terminate. Use a bounded worklist for pattern analysis. Exhausting it must produce a diagnostic, never an unearned exhaustiveness claim.

### 2C · Functions only where justified

Prefer a bounded tree fold or explicit stack. If the parser and a creative example both become substantially simpler with recursive functions, prototype direct self-calls with an explicit depth ceiling and shared fuel. Keep indirect cycles forbidden initially. Use evaluator-managed frames so host stack overflow cannot decide behaviour. Tail calls may reuse frames but must still spend fuel. Preserve effect checks through recursive and imported calls.

**Exit test.** Render a nested line drawing with independently selectable branches. Traverse a musical phrase with the same machinery. Exercise a deep chain, wide tree, shared subtree, missing child, cycle, unreachable node and non-exhaustive match. At the limit the operation succeeds. One level beyond it returns a located refusal without partial effects.

## Release 3 · Larger projects and accessible tooling

**Modules.** Extend the existing resolver and summaries with an inspectable dependency graph, exported signatures, definition locations and cross-module references. Cache only after measuring a benefit. Key reusable results by source, transitive interfaces or implementation digests as appropriate, language version, active libraries, policy and capability manifest. A changed imported default or capability must invalidate dependent checks.

**Bytes.** Start with immutable bounded buffers, strict UTF-8 encode/decode, slicing, concatenation and checked integer reads with explicit byte order. Give malformed input an offset. Demonstrate MIDI event inspection and a compact drawing export before designing a bytecode format. Keep file and device access outside the language.

**AI and human tooling.** Provide one structured diagnostic containing a stable code, primary span, related spans, expected and actual types, active limit and a suggested repair where known. Render it in text and JSON. Offer a bounded trace of state transitions and an explanation of why a proposed action was refused. Keep tracing opt-in.

### Budget policy

Current core defaults at the baseline include 32,768 source bytes per module, 2,000 syntax nodes, 50,000 fuel, call depth 32, 2,000 list elements and 8,192 string units. The 32-module graph has aggregate limits of 131,072 source bytes and 8,000 syntax nodes. These are distinct from the publisher’s own limits.

| Context | Policy |
|---|---|
| Reader and live playback | Preserve current limits. No compiler, source-loading or additional effects by default. |
| Studio and print | Keep existing authoring and heavy-print controls. Perform expensive preparation before playback. |
| Engineering | Proposed opt-in offline host policy. Size limits from measured projects. Include aggregate text, nodes, collections, frames, temporary memory and output. |
| Bootstrap | Proposed offline build policy. Pin the toolchain, target, input graph and resource manifest. Reject missing or unbounded limits. |

A source file may declare requirements. Only the host grants a profile. A larger computational budget never grants a wider capability set. Do not increase general reader limits to accommodate compiler examples. Report the largest accepted fixture and smallest refused fixture for each new resource.

## Route to self-hosting

Progress only when the preceding release delivers its independent benefit. Maintain a published feature matrix of supported, rejected and untested constructs at every stage.

| Gate | Deliverable | Evidence required |
|---|---|---|
| S1 | Lexer and formatter in SIMON | Match reference tokens and spans on valid and invalid fixtures. Formatting twice is stable and preserves parsed meaning. |
| S2 | Parser for expressions, then modules | Match normalised syntax trees and spans. Check precedence, associativity, nesting and recovery from malformed input. |
| S3 | Resolver and checker | Match exported types, scope resolution, pattern coverage, capability restrictions and stable diagnostic codes. Reject unsupported constructs explicitly. |
| S4 | Evaluator and planner | Compare values, state transitions, ordered plans and refusal categories. Run with mock capabilities and prove no effects occur during planning. |
| S5 | Portable target decision | Compare a small bytecode interpreter with an existing portable target on startup, size, memory, determinism, portability and cost accounting. Record the decision before building a backend. |
| S6 | Reproducible compiler bootstrap | Run the compiler written in SIMON under the trusted seed to build C1. Let C1 build C2 and C2 build C3 from identical source. Require byte-identical C2 and C3 with deterministic metadata and independent conformance tests. |

Keep the seed compiler and a documented clean rebuild route. A stable rebuild alone cannot establish correctness. Report the trusted runtime, host adapters and all remaining external build dependencies. Claim full self-hosting only when the compiler source and the declared language version are supported, with no hidden delegation of lexing, parsing, checking or code generation to TypeScript.

## Verification and delivery

For each change, add unit tests, a runnable SIMON example, malformed and adversarial fixtures, updated discovery, migration notes and a receipt with the commit, commands, environment and measured results. Compare normal and constrained profiles. Run npm test and npm run bench. Review regressions against Release 0 before raising any ceiling.

Retain [Club 27](https://github.com/matthewjameswatkins1978-cyber/simon/blob/f76082cbebce0f62e2268d3ec21d0204cd032392/examples/club27/README.md) as a publishing regression. Rebuild the 27 lines, 43 paths and 72 views, verify both receipts and run the independent Python comparison against the original workshop. Keep Python outside production. Add a POST test that validates a replacement score while the current sequence continues, then switches at a selected beat. Do not infer audio continuity from a successful parser test.

**First implementation packet — SIMON-PLUS-001A.** Measure the baseline, add scalar-safe cursor advancement and strict numeric diagnostics, prototype run_steps, then deliver the three-cue example and arithmetic lexer comparison. Use the existing lists for the first small fixture. Record where tables or builders materially help before implementing them. Stop this packet at a reviewable demonstration. Leave recursive type rules, general execution limits and the compiler backend untouched.
