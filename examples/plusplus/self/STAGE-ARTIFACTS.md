# PI-SIMON-008C — Share immutable compiler data

Accepted base: `d3b6b7325eb8a19ffa312e4eadf6ac568d814020` (`pi/simon-008b-compact`).

This packet adds an offline stage driver and contract tests under `examples/plusplus/self`. It passes immutable syntax data to resolution in one process, compares direct and serialized runs, rejects stale/incompatible/expired data, and measures copies, peak memory and repeated-run retention. Accepted `parse.simon`, `resolver.simon`, `engine.mjs`, ordinary JSON indexes, the TypeScript reference, reader budgets and host permissions are unchanged.

## Host boundary finding

`plan()` deep-copies and freezes event payloads with `snapshotPlainValue(..., {freeze:true})` and exports state through `exportBoundedJsonWithBudget` into fresh plain objects. Therefore:

- **Cross-`plan()` zero-copy sharing is not available.** Passing a frozen JS artifact to a second `plan()` call necessarily copies it at the event snapshot; returning it from the first call also copied it at state export.
- **Sharing inside one SIMON evaluation is safe and used.** `stage_combined` runs `tokenize`, `parse`, `build_index` and `buildres` in one evaluation using the same immutable SIMON token/index values. No artifact export/import occurs between syntax and resolution.

This is not a blocker for the implemented safe path. If a future requirement is zero-copy sharing across separate `plan()` calls, the runtime/host would need an explicit immutable-artifact injection capability; the current driver does not claim that.

## Offline stage contract

- **Schema/version:** `pi-simon-008c-stage-artifact-v1`, version `1`.
- **Revision:** `sha256:` over schema/version, creation and expiry times, `eventsIncluded`, source, tokens, events (when included), index metadata/nodes and parse metadata. Wrong revision or mutated source/tokens/parse data rejects with `REVISION_MISMATCH`.
- **Ownership:** artifact data is deeply frozen and owned by the caller; a local lease object (`createArtifactLease`) holds the only driver reference. `lease.release()` is idempotent, drops the reference (`lease.artifact === null`) and makes resolution reject with `ARTIFACT_RELEASED`. The caller must also drop its own references to reclaim the data. Resolution requires deeply frozen data. Import JSON with `deserializeArtifact` to validate and freeze it. Release is per lease; there is no global handle registry.
- **Lifetime/expiry:** artifacts carry `createdAt` and exclusive `expiresAt` (default TTL 300,000 ms). Resolution, serialization and deserialization reject `now >= expiresAt` with `ARTIFACT_EXPIRED`; serialized artifacts preserve expiry. Each stage reads the clock again unless the caller supplies a fixed test time. Times must be non-negative safe integers. A clock before creation returns `ARTIFACT_NOT_YET_VALID`. The revision identifies one artifact lifetime, so renewing an artifact changes its revision. Recreate any artifacts produced before this review.
- **Schema rejection:** wrong schema or version rejects with `INCOMPATIBLE_SCHEMA`; malformed serialized text rejects with `INVALID_ARTIFACT_JSON`.
- **Events opt-in:** new internal syntax calls default to `includeEvents:false` (`events: []`, `eventsIncluded:false`). `includeEvents:true` includes full events; existing `parseSource`/`on parse` callers still receive full events unchanged. Artifact revision covers events when included.
- **Cumulative resource charging:** `createCumulativeBudget` subtracts spent fuel/allocations from the local limits before each stage; cumulative calls, fuel, allocations, max call depth and action count are reported. If no fuel/allocation remains before a stage, `CUMULATIVE_BUDGET_EXHAUSTED` is returned; plan budget refusals propagate with their code/category. Exact refusal codes can differ when a budget cuts between stages (for example direct combined `FUEL_EXHAUSTED` vs serialized `CUMULATIVE_BUDGET_EXHAUSTED` at exactly the syntax-stage fuel).
- **No implicit file access:** the driver reads its local SIMON programme sources at module load and receives source text in memory; stage execution performs no file reads, module loading, grants or actions.

### Offline limit override

The stage program is `parse.simon + resolver.simon + stage-handlers.mjs` at **82,322 bytes** (local `maxSourceBytes` 90,112). The offline stage driver overrides `maxActionPayloadBytes` from the default **65,536** to **12,000,000** (matching local `maxStateBytes`) only for its own `plan()` calls that carry tokens/index as an artifact event. This is necessary because the self index/tokens exceed 65,536 bytes; reader/live/default limits (including `DEFAULT_LIMITS.maxActionPayloadBytes`) are unchanged.

## Modes

| Mode | Stages | Syntax→resolution artifact copies | Serialization |
|---|---|---|---|
| `direct-combined` | one `stage_combined` evaluation | 0 host boundary copies; shared immutable SIMON values | none |
| `direct-artifact` | `stage_syntax` -> frozen artifact -> `stage_resolve` | 2 transfers (state export + resolver event snapshot) | none |
| `serialized` | `stage_syntax` -> JSON -> `stage_resolve` | 3 transfers (export + JSON + snapshot) | JSON stringify + parse |

Copy counts are boundary-level token/node/event elements and serialized bytes, not runtime allocator instrumentation; internal evaluator work is reported separately by fuel/allocations.

## Commands

```sh
npm ci
npm run build
node examples/plusplus/self/stage-artifacts-check.mjs
node examples/plusplus/self/stage-artifacts-measure.mjs --output examples/plusplus/self/stage-artifacts-report.json
```

## Contract coverage

`stage-artifacts-check.mjs` passes for score, branches, Unicode, empty, malformed, unbound, ambiguous-pattern and self sources:

- direct-combined, direct-artifact and serialized runs have identical parse diagnostics and identical bindings (`scopes`, `declarations`, `references`, `errors`, `totals`, `valid`) and match accepted `parseSource`/`resolveSource` bindings/diagnostics.
- wrong revision (direct, serialized and mutated source/tokens), incompatible schema/version, expired artifacts (resolve/serialize/deserialize), released leases, malformed JSON, invalid TTL/now options, per-artifact release independence and low-budget refusals are covered.
- exact syntax-fuel cumulative budget: stage one succeeds, second stage refuses `CUMULATIVE_BUDGET_EXHAUSTED` without spending more fuel; direct combined refuses `FUEL_EXHAUSTED` at the same cap; both are budget-category refusals with no bindings.
- events default omitted and opt-in events equal accepted parser events; artifact immutability (`Object.isFrozen` top-level, tokens, nodes, parse and diagnostic objects) and revision format are checked.
- cumulative serialized fuel is within local limits for self (132,487,972 <= 150,000,000) and allocations 3,528,803 <= 5,000,000.

## Review checks

All three paths passed the same six additional inputs including Unicode, nested groups, a bad escape and a scope error. On the Unicode input, each path succeeded with its measured fuel and allocation totals and refused a budget one unit below either total. An advancing test clock expired the direct and serialized artifacts between creation and use.

The review reran the score memory probes with the corrected validator. Child peak RSS was 251,276 KiB combined, 256,596 KiB with the frozen artifact and 257,004 KiB after serialization. The serialized payload was 445,150 bytes. After five direct artifact resolutions, heap growth relative to the pre-creation baseline was 403,280 bytes with release and 947,640 bytes without. These are single-process observations subject to garbage collection and concurrent load.

## Measurements

The full report below records the submitted implementation at `55a248d`. It predates the lifetime and immutability checks above. Use the commands above for current timings. The corrected self run reproduced both reported fuel counts and the serialized byte count.

Node `v24.22.3`, win32 x64, AMD Ryzen 9 3900X 12-Core (24 logical CPUs), 34,265,292,800 bytes memory. Raw samples and child memory/retention data are in `stage-artifacts-report.json`; self uses 2 measured runs, other cases 5, with one warmup each. Some verification ran concurrently, so timings are illustrative.

| Case | Tokens/Nodes | Direct combined median ms / fuel | Direct artifact median ms / fuel | Serialized median ms / fuel | Serialized bytes | Copies (combined / direct artifact / serialized) |
|---|---:|---:|---:|---:|---:|---|
| `self` | 12,795 / 30,081 | 13,550.767 / 131,329,609 | 14,774.864 / 132,487,972 | 14,734.884 / 132,487,972 | 7,650,406 | 0/0; 25,590 tok + 60,162 nodes; 38,385 tok + 90,243 nodes |
| `score` | 837 / 1,804 | 766.409 / 8,075,537 | 846.437 / 8,146,430 | 849.784 / 8,146,430 | 445,150 | 0/0; 1,674 tok + 3,608 nodes; 2,511 tok + 5,412 nodes |
| `branches` | 319 / 682 | 264.596 / 2,452,568 | 288.902 / 2,479,441 | 293.263 / 2,479,441 | 166,427 | 0/0; 638 tok + 1,364 nodes; 957 tok + 2,046 nodes |
| `equal-token-shallow` | 136 / 180 | 72.920 / 616,228 | 82.321 / 624,381 | 103.522 / 624,381 | 48,854 | 0/0; 272 tok + 360 nodes; 408 tok + 540 nodes |
| `equal-token-deep` | 136 / 642 | 368.051 / 6,507,582 | 392.293 / 6,529,595 | 388.657 / 6,529,595 | 134,007 | 0/0; 272 tok + 1,284 nodes; 408 tok + 1,926 nodes |
| `unicode` | 10 / 12 | 6.375 / 44,876 | 6.377 / 45,469 | 6.500 / 45,469 | 3,768 | 0/0; 20 tok + 24 nodes; 30 tok + 36 nodes |
| `empty` | 1 / 0 | 0.405 / 2,826 | 0.495 / 2,879 | 0.552 / 2,879 | 587 | 0/0; 2 tok; 3 tok |
| `malformed` | 11 / 0 | 2.600 / 23,273 | 2.887 / 23,514 | 4.283 / 23,514 | 1,758 | 0/0; 22 tok; 33 tok |
| `unbound` | 10 / 12 | 5.733 / 46,186 | 6.713 / 46,779 | 6.729 / 46,779 | 3,667 | 0/0; 20 tok + 24 nodes; 30 tok + 36 nodes |
| `ambiguous-pattern` | 44 / 36 | 20.088 / 170,224 | 24.157 / 172,217 | 23.141 / 172,217 | 11,811 | 0/0; 88 tok + 72 nodes; 132 tok + 108 nodes |

Self cumulative allocations: direct combined 3,528,802; direct artifact/serialized 3,528,803. Self artifact JSON bytes: 7,650,406 (events omitted). Self resolution JSON bytes: 676,956 for all modes.

**Aggregate across the 10 measured cases (sums of independent runs, not one budget):** direct combined 0 token/node copies; direct artifact 28,598 token copies + 66,898 node copies; serialized 42,897 token copies + 100,347 node copies + 8,466,435 serialized bytes. Direct combined fuel sum 149,268,909; direct artifact/serialized 150,558,677.

### Peak child memory

| Case | Direct combined maxRSS KiB | Direct artifact maxRSS KiB | Serialized maxRSS KiB |
|---|---:|---:|---:|
| `self` | 450,920 | 429,008 | 433,796 |
| `score` | 246,292 | 251,196 | 251,044 |
| `branches` | 236,840 | 243,360 | 244,000 |
| `equal-token-shallow` | 225,060 | 236,824 | 235,504 |
| `equal-token-deep` | 236,664 | 242,628 | 241,912 |
| `unicode` | 202,944 | 233,132 | 222,256 |
| `empty` | 202,444 | 222,132 | 222,784 |
| `malformed` | 222,696 | 222,356 | 197,272 |
| `unbound` | 222,604 | 189,664 | 221,016 |
| `ambiguous-pattern` | 233,248 | 232,672 | 235,364 |

`maxRSS` includes process startup, bootstrap compile and parse baseline; small-case differences are mostly allocator/GC noise.

### Repeated-run retention (fresh child with `--expose-gc`)

| Case / mode | Runs | Release | Artifact heap bytes | Retained after runs | Retained after release | After release vs before create |
|---|---:|---|---:|---:|---:|---:|
| score / direct-artifact | 8 | true | 828,304 | 21,352 | −445,360 | 382,944 |
| score / direct-artifact | 8 | false | 829,704 | 24,280 | −392 | 829,312 |
| score / serialized | 8 | true | 829,904 | 51,664 | −430,104 | 399,800 |
| score / serialized | 8 | false | 829,368 | 45,376 | 15,328 | 844,696 |
| score / direct-combined | 8 | true | — | 421,000 | 400,408 | 350,296 |
| empty / direct-artifact | 20 | true | 247,368 | 95,640 | 90,360 | 337,728 |
| empty / serialized | 20 | true | 247,440 | 101,464 | 96,616 | 344,056 |
| self / direct-combined | 2 | true | — | 426,872 | 344,976 | 295,336 |
| self / direct-artifact | 2 | true | 7,581,616 | 56,856 | −7,180,344 | 401,272 |

Release controls show the artifact heap is retained when `release:false` and dropped when released; negative values are relative to the post-create baseline and include GC/JIT baseline noise.

### Events opt-in

| Case | Events omitted artifact bytes | Events included artifact bytes | Delta | Events | Match accepted |
|---|---:|---:|---:|---:|---|
| `score` | 445,150 | 574,272 | 129,122 | 4,445 | true |
| `branches` | 166,427 | 215,131 | 48,704 | 1,683 | true |
| `self` | 7,650,406 | 9,855,023 | 2,204,617 | 72,957 | true |

## Adversarial case

An artifact with valid revision but expired lifetime (`now >= expiresAt`) rejects with `ARTIFACT_EXPIRED` on direct resolve, serialize and deserialize. At exactly the syntax-stage fuel (6,360,812 on score), the syntax stage succeeds, then cumulative second-stage resolution refuses `CUMULATIVE_BUDGET_EXHAUSTED` without spending more fuel; direct combined at the same cap refuses `FUEL_EXHAUSTED`. Wrong revision, incompatible schema/version, released lease, malformed JSON and non-positive TTL/negative now are also rejected with stable codes.

## Limitations

- Cross-`plan()` zero-copy sharing is unavailable in the current host; direct sharing is limited to one SIMON evaluation. Direct-artifact and serialized paths copy at host boundaries.
- Copy counts are boundary-level transfer counts, not runtime allocator instrumentation; internal SIMON work is reported by fuel/allocations.
- The offline driver locally overrides `maxActionPayloadBytes` for artifact event payloads; reader/live/default limits and permissions are unchanged.
- Exact budget refusal codes can differ when a budget cuts between stages; both direct and serialized budget refusals are categorized `budget` and return no bindings.
- Artifact revision includes optional events, so includeEvents true/false produce different revisions; events are not needed by resolution.
- Peak memory is child `maxRSS` including startup/bootstrap baseline; retention heap deltas are GC-influenced.
- Report source normalization: self uses accepted CRLF profile fixture; score/branches are LF-normalized. Semantics are exact for supplied code units.
- No production integration, module loading, permission change, reader-limit change or reference change.
