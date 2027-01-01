# PI-SIMON-008A — Profile compiler stages

Accepted base: `676808d14ecdd8495975e941764d85d9a7aec735` (`pi/simon-008-bindings`).

The self fixture uses CRLF on every platform to reproduce the recorded offsets and byte count. When a stage subset omits full mode, verification uses an untimed accepted parse. With verification disabled and no full output, the equal-token comparison is unavailable.

This packet measured the accepted 008 scanner, parser, index, full output and local resolver before choosing any optimisation. It did **not** change `parse.simon`, `resolver.simon`, `engine.mjs`, `src/`, host permissions, reader budgets or the TypeScript reference.

## Reproduction

```sh
npm ci
npm run build
node examples/plusplus/self/profile.mjs --output examples/plusplus/self/profile-report.json
node examples/plusplus/self/profile-check.mjs
```

Run `npm test` separately from the benchmark; the full report run took about 726 seconds on the named machine below because the self resolver is executed with five warm measured samples plus five evaluation-separation samples and a memory-probe child.

## Environment

- Runtime: Node `v24.22.3`, V8 `13.6.233.17-node.63`, `win32` `x64`
- Machine: AMD Ryzen 9 3900X 12-Core Processor, 24 logical CPUs, 34,265,292,800 bytes total memory
- Accepted local offline limits (unchanged): source/string 90,112, list 400,000, AST nodes 18,000, fuel 150,000,000, state 12,000,000, allocations 5,000,000, nesting 64
- Dry-run/report commands are offline and use only existing `plan()` with the local profile; no module loading, grants or actions occur.

## Files

- `profile.mjs` — offline benchmark driver and CLI; exports `runProfile()` and `runMemoryProbe()`.
- `profile-fixtures.mjs` — deterministic fixtures: `self` (`parse.simon`), `repeat-4/8/16/32` (reusing `scaling.mjs` `repeatedSource`), and the equal-token shallow/deep pair.
- `profile-stage-handlers.mjs` — profiler-only SIMON handlers that reuse the accepted scanner/parser/index/resolver functions; full mode uses the accepted `on parse` and `on resolve` handlers directly.
- `profile-instrumentation.mjs` — isolated in-memory LF-normalised profiling copy that counts parser pending-list and index stack copies; never used for timed rows.
- `profile-report.json` — machine-readable report with all raw samples, medians, fuel/allocations, output bytes, peak memory and stack counts.
- `profile-check.mjs` — packet-specific validation of the report, limits, fixture invariants, shared-output verification, instrumentation counts and a fast two-fixture driver smoke including the memory-probe child CLI.

## Stages and output verification

| Stage | Work included | Output shape | Verified against full |
|---|---|---|---|
| `scan` | scanner/tokenizer only | tokens | tokens identical |
| `parse` | scanner + parser, no index | tokens, events, ok/problem/offset | tokens, events and parse decision identical |
| `index-no-events` | scanner + parser + index build | tokens, index, ok/problem/offset; no `events` field | tokens, index and parse decision identical; events proven omitted |
| `full` | accepted `on parse` handler | tokens, events, index, diagnostic and parse fields | matches accepted `parseSource()` fields and metrics exactly |
| `resolve` | accepted `on resolve` handler: tokenize + parse + index + `buildres` | raw resolver state B | projected scopes/declarations/references/errors/totals/valid and metrics match accepted `resolveSource()` |

Every fixture/stage shared-output check passed. `full` and `resolve` matched the accepted driver exactly, including fuel and allocations. The instrumentation outputs were also checked against full-mode token/event/node counts.

## Measurement methods

- **Samples:** one warmup plus **five measured runs** per case/stage for full-output `plan()` timing (`performance.now()` around synchronous calls); raw samples and min/median/max are retained in `profile-report.json`.
- **Evaluation vs boundary conversion:** the same full-output handler is run with the local plan override `maxStateBytes: 1`; handler evaluation completes and state export refuses `STATE_TOO_LARGE` immediately. `evaluationMedianMs` includes the event-source snapshot and refusal/error overhead. `boundaryConversionEstimateMs = max(0, fullMedianMs - evaluationMedianMs)`. The empty-handler `noopMedianMs` records shared plan/input-snapshot overhead (0.16–0.18 ms on self).
- **Encoding:** measured outside `plan()` with separate warm loops for `JSON.stringify(state)` and `Buffer.from(json,'utf8')`; `encoding.totalMedianMs` is the sum of both medians. `outputBytes` is UTF-8 JSON state size.
- **Peak memory:** fresh Node child process per case/stage, one executed stage run, `process.resourceUsage().maxRSS` in KiB at exit. It includes process startup, engine bootstrap compile, stage-program compile and the stage run; it is a process peak, not an isolated incremental heap measurement.
- **Stack copies:** isolated profiling copy adds operation/element counters:
  - parser pending list: slice/concat operations and copied/constructed elements (`pc`/`pe`);
  - index reverse pass: stack push/pop operations and copied elements (`rc`/`re`);
  - index build pass: trimmed/new-stack slice/concat operations and copied elements (`bc`/`be`).

## Self results

Accepted `parse.simon` (`40,198` bytes, `12,794` significant tokens, `72,957` events, `30,081` index nodes, SHA-256 `98e9fef2c5649e5bed70b92f1c1ca4eb3572788be66e0b0f4b47d37cf04d9c8b`):

| Stage | Median ms | Eval work est. ms | Boundary est. ms | Encoding ms | Fuel | Allocations | Output bytes | Peak KiB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `scan` | 1,016.526 | 852.266 | 164.083 | 6.177 | 4,997,460 | 277,104 | 1,572,084 | 284,052 |
| `parse` | 7,885.680 | 7,835.775 | 49.728 | 13.404 | 77,401,468 | 1,392,937 | 3,776,752 | 334,788 |
| `index-no-events` | 10,238.295 | 9,912.474 | 325.644 | 23.772 | 99,534,046 | 2,122,828 | 7,605,676 | 386,028 |
| `full` | 10,699.818 | 10,060.650 | 638.991 | 35.412 | 99,752,972 | 2,122,829 | 9,810,413 | 385,004 |
| `resolve` | 13,552.055 | 13,726.590* | 0* | 1.792 | 131,329,511 | 3,528,798 | 503,897 | 399,260 |

\* For `resolve`, the five-run median of the `maxStateBytes:1` evaluation probe (13,726.749 ms) slightly exceeded the full median (13,552.055 ms) due to run-to-run noise/GC; the boundary time estimate is clipped to 0 while its fuel estimate is 50,481. This is reported rather than smoothed away.

Self stack copies (same point after parser/index work):

- Parser pending: **231,969** slice/concat operations, **16,343,452** elements copied/constructed.
- Index reverse stack: **60,162** operations, **2,088,745** elements copied.
- Index build stack: **120,045** operations, **4,117,421** elements copied.
- Scanner alone has zero stack copies; parser alone has pending copies and zero index copies.

## Fixture series (median full and resolve ms)

| Case | Bytes | Tokens | Events | Nodes | Scan | Parse | Index-no-events | Full | Resolve |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `self` | 40,198 | 12,794 | 72,957 | 30,081 | 1,016.526 | 7,885.680 | 10,238.295 | 10,699.818 | 13,552.055 |
| `repeat-4` | 216 | 100 | 493 | 196 | 6.189 | 41.558 | 58.164 | 58.630 | 72.128 |
| `repeat-8` | 432 | 200 | 985 | 392 | 12.608 | 82.570 | 118.031 | 120.044 | 144.991 |
| `repeat-16` | 882 | 400 | 1,969 | 784 | 25.528 | 165.664 | 231.318 | 238.286 | 293.433 |
| `repeat-32` | 1,794 | 800 | 3,937 | 1,568 | 51.461 | 331.969 | 461.895 | 467.604 | 595.375 |
| `equal-token-shallow` | 295 | 135 | 496 | 180 | 8.171 | 45.540 | 64.526 | 69.019 | 74.946 |
| `equal-token-deep` | 147 | 135 | 1,420 | 642 | 6.601 | 232.459 | 331.760 | 313.539 | 378.989 |

The repeat series contains unresolved `inner` calls from the shared `scaling.mjs` fixture, so its resolver rows include one resolution error per declaration; parser/index/full fuel matches the accepted scaling series.

## Adversarial equal-token case

`equal-token-shallow` (15 flat functions, 295 bytes, SHA-256 `c461e6eb080236a49ffed016cbcd48ce72700904bd95af7cc3ddf860baf109f4`) and `equal-token-deep` (one function with 63 nested parentheses, 147 bytes, SHA-256 `66c23b4e3089c3f1a24c1711c0b33e6d2ad0401d843bdf668cd8f3b462fd5401`) both have **135 significant tokens**:

| Metric | Shallow | Deep | Ratio |
|---|---:|---:|---:|
| Significant tokens | 135 | 135 | 1.0× |
| Events | 496 | 1,420 | 2.86× |
| Index nodes | 180 | 642 | 3.57× |
| Full median ms | 69.019 | 313.539 | 4.54× |
| Resolve median ms | 74.946 | 378.989 | 5.06× |
| Full fuel | 487,353 | 5,415,017 | 11.11× |
| Pending elements copied | 16,846 | 2,772,130 | 164.6× |
| Index stack elements copied | 6,135 | 1,235,209 | 201.3× |

Equal token count does not mean equal compiler cost: nesting depth dominates pending-list and index-stack copy volume, event/node counts, fuel and wall time.

## Ranked bottlenecks (observed, before optimisation)

1. **Evaluation dominates every self stage.** Cumulative self evaluation work ranking: `resolve` 13,726.590 ms > `full` 10,060.650 ms > `index-no-events` 9,912.474 ms > `parse` 7,835.775 ms > `scan` 852.266 ms. The accepted resolver is the largest single stage total (13,552.055 ms full-output median, 131,329,511 fuel).
2. **Resolution analysis is a substantial increment over parse+index.** `resolve` evaluation minus `index-no-events` evaluation estimates **3,814.098 ms** for `buildres` plus resolver wrapper work on self; tokenize+parse+index dominates the remaining resolver time.
3. **Index building and parser pending copies are the next cost centres inside parse/full.** Self `index-no-events` adds about 2,352.8 ms median over `parse` and consumes about 231,969 pending-list operations (16.3M copied elements) plus 180,207 index-stack operations (6.2M copied elements). The equal-token deep fixture shows stack copies growing by two orders of magnitude for the same token count.
4. **Boundary conversion is measurable but smaller than evaluation.** Self `full` export estimate is **638.991 ms** (fuel delta 798,056), `index-no-events` 325.644 ms, `scan` 164.083 ms, `parse` 49.728 ms; `resolve` is within run noise (0 ms clipped, fuel delta 50,481).
5. **JSON/UTF-8 encoding is small in this host setup.** Self `full` encoding median 35.412 ms for 9,810,413 output bytes; others 1.8–23.8 ms.
6. **Peak memory tracks the largest stage payloads plus process baseline.** Self child peaks: `resolve` 399,260 KiB > `index-no-events` 386,028 KiB > `full` 385,004 KiB > `parse` 334,788 KiB > `scan` 284,052 KiB; small fixtures share a ~171 MB process/compile baseline, so incremental memory is not isolated by maxRSS alone.

**Stop point:** no optimisation was applied in 008A. The evidence points future work toward pending-list and index-stack copying and the resolver/index evaluation path, not encoding.

## What these measurements cannot isolate

- `plan()` includes event-source snapshot and handler-result validation. The noop baseline records that shared overhead (0.16–0.18 ms on self), but every stage includes it.
- Evaluation vs boundary conversion is a paired-handler estimate using `maxStateBytes: 1` refusal, not a timer inside the evaluator/export routine; it includes refusal/error overhead. Boundary estimates clipped at zero can hide noise smaller than run variation.
- Encoding is measured as `JSON.stringify` plus `Buffer.from(json,'utf8')` outside `plan()`; it excludes host transport, disk/network I/O and downstream consumer work.
- Resolution is one accepted `on resolve` handler that re-tokenizes, parses, indexes and resolves. The `buildres` increment is estimated by subtracting `index-no-events` evaluation from `resolve` evaluation on the same fixture; resolver internals are not separately timed.
- Stage rows are cumulative, not additive: `full` contains scanner+parser+index, `index-no-events` contains scanner+parser+index, `parse` contains scanner+parser, and `resolve` contains tokenize+parse+index+buildres.
- Stack-copy counters come from an isolated LF-normalised profiling copy; they are source-level operation/element counts, not allocator bytes or garbage-collection time, and counter runs are excluded from timing.
- Peak memory is process-wide child `maxRSS`, including compile/startup baseline; it cannot attribute memory to a single list or show GC residency.
- Wall-clock medians are sensitive to JIT, GC, machine load and thermal state; raw samples and min/max are in `profile-report.json`. No native assembly/cache claim is made.
- The TypeScript reference implementation remains independent and untouched; it was not used as a profiler or as an oracle during timing.
