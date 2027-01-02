# PI-SIMON-008D — Benchmark compiler collections

Accepted base: `81dd07f1224a0e0b49ba5debc19ad5cc316742db` (`pi/simon-008c-artifacts`). Branch: `pi/simon-008d-collections`.

This packet is an offline benchmark and contract experiment. It does **not** adopt a collection representation, change the accepted parser/resolver/engine, add runtime builtins, alter reader/live limits or change host permissions. `collection-report.json` holds all 119 fixture/workload/strategy rows, raw warm samples, probes and metadata; this document summarises the contract, methods and findings.

## Files

- `collection-program.mjs` — offline SIMON programme with four collection prototypes (`existing` plain slice/concat list, `tail-stack` chunked persistent stack, `small-flat` bounded flat list, `vector32` 4-level 32-way vector) and a `builder` append handler using `collect_steps`. No `.simon` file is added to the tracked corpus.
- `collection-traces.mjs` — fixture-derived traces: per-step parser pending push counts from an isolated in-memory instrumented copy of accepted `parse.simon`, and accepted index node depths from `parseSource()`. Accepted source is unchanged.
- `collection-experiments.mjs` — benchmark driver/report builder; spawns one fresh child per cold case.
- `collection-child.mjs` — measurement child: one cold `plan()` call, then warmup and measured calls in the same process.
- `collection-check.mjs` — packet contract, differential order, persistence, branching, bounds, capacity, empty, fixture-trace and report checks.
- `collection-report.json` — raw machine-readable report (CRLF).
- `COLLECTIONS.md` — this summary.

## Prototypes

| Strategy | Representation | Operations |
|---|---|---|
| `existing` | plain `list<num>` | current compiler style: `slice` for pop/trim, `concat` for push-many/settop; copies the whole list |
| `tail-stack` | `{size, top:list<num>, tail:list<list<num>>}` | persistent chunked stack, chunk size 16; top chunk is flat and older full chunks are shared immutable lists; push copies the top chunk, chunk rollover copies the chunk spine, pop slices the top chunk or promotes the next shared chunk; index trim pops to depth; old versions keep shared chunks |
| `small-flat` | plain `list<num>` with capacity 64 | same flat operations with an explicit `CAPACITY_EXCEEDED` refusal above 64 elements; tests empty, tiny sizes and capacity boundaries |
| `vector32` | `{size, root}` 4-level 32-way trie (`list<list<list<list<num>>>>`) | persistent path copy: append/replace copies only the path nodes (up to 32 slots per level); `size` controls logical truncation after pops; final materialisation flattens and truncates |
| `builder` | `collect_steps` | append-only output uses the existing host mutable builder instead of repeated list copies; counts the final `n` output slots once |

`tail-stack` structural sharing is at the immutable chunk level, not a recursive cons cell: SIMON forbids recursive types and recursive calls. Reversing a copying array still copies: the tail-stack append experiment materialises by flattening and reversing and reports that final copy explicitly.

Index frames are encoded as `id*100000 + next` numeric values to isolate collection cost from frame payload fields. Pending traces are push-count traces; numeric rule IDs preserve stack depth and order operations without embedding rule-name strings.

## Pending trace domain

Pending traces start with depth 1 (`Program`). Each step pops one rule and then pushes an integer count `n` of generated numeric rule IDs. The supported domain is:

- `n` is an integer in `0..7` (the maximum `push_vals` constructs);
- the stack never underflows: after the pop at each step, depth must be non-negative.

All four public pending handlers (`coll_existing`, `coll_tail`, `coll_flat`, `coll_vector`) validate the whole trace before replay and return `ok:false` with `size:0`, `top:-1` and empty items on refusal: `PENDING_PUSH_OUT_OF_RANGE` for non-integer, negative or `>7` counts, and `PENDING_UNDERFLOW` for popping an empty stack. `[7]` is the valid upper boundary (size 7, top 2, items `[2,3,4,5,6,7,8]`); `[8]` refuses `PENDING_PUSH_OUT_OF_RANGE`; `[0,0]` refuses `PENDING_UNDERFLOW`. The benchmark driver validates fixture traces with `validatePendingOps` before spawning a child, and the child uses dedicated `*_bench` pending handlers that replay only prevalidated valid traces; valid benchmark replay is therefore unchanged and comparable. Direct probes use the public validating handlers.

## Index trace domain

Index traces start at stack size 0. Each depth must be an integer >= 0 and <= current stack size (preorder depth increases by at most one and may decrease freely); depth 0 resets to one root frame, depth d>0 leaves d+1 frames. All four public index handlers validate the whole trace before replay and refuse invalid depths with ok:false, size 0, top -1, items [] and reason INDEX_DEPTH_OUT_OF_RANGE. [0,2] refuses consistently (previously partial [0] except small-flat); [0,1,2] is valid with tail-stack copy count 17 (including the slice copy in ts_set_top). The benchmark driver validates fixture index traces with validateIndexDepths before spawning a child; the child uses prevalidated *_bench index replay handlers.

## Branch domain

Branch traces are [n, updates]. Supported domain: integer n >= 0 and integer updates u with 0 <= u <= n. Invalid size refuses BRANCH_SIZE_INVALID; invalid updates (negative, non-integer, or u > n) refuses BRANCH_UPDATES_OUT_OF_RANGE. For u <= n, indices floor((k+1)n/(u+1)) are distinct, so old/new sums are exact from actual contents; [2,3] and [0,1] refuse consistently across all four strategies, [0,0] is valid empty, and [5,5] is valid. The benchmark driver validates branch traces with validateBranchOps before spawning a child; the child uses prevalidated *_bench branch replay handlers. collection-check computes reference old/new sums directly from actual item arrays, not from a sum delta formula.

## Fixtures and traces (008A)

All seven 008A fixtures are used. Pending traces come from accepted parser steps; index traces come from accepted index node depths. Trace preparation is outside measured timings.

| Fixture | Bytes | Tokens | Events | Nodes | Index max depth | Pending steps | Pending max depth | Index trace hash (prefix) |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `self` | 40,198 | 12,794 | 72,957 | 30,081 | 118 | 122,382 | 238 | `765498f61b` |
| `repeat-4` | 216 | 100 | 493 | 196 | 22 | 753 | 49 | `8e049a3ef6` |
| `repeat-8` | 432 | 200 | 985 | 392 | 22 | 1,501 | 49 | `2bb0b0b28f` |
| `repeat-16` | 882 | 400 | 1,969 | 784 | 22 | 2,997 | 49 | `a9318aa856` |
| `repeat-32` | 1,794 | 800 | 3,937 | 1,568 | 22 | 5,989 | 49 | `b6e626d5b3` |
| `equal-token-shallow` | 295 | 135 | 496 | 180 | 11 | 785 | 26 | `774e84b31f` |
| `equal-token-deep` | 147 | 135 | 1,420 | 642 | 641 | 2,136 | 1,349 | `a6c1ec0197` |

Full hashes, pending push totals and index final stack sizes are in `collection-report.json` under `fixtureTraces`.

## Measurement methods

- **Cold:** first `plan()` call in a fresh Node child process after module import/program compile; no prior handler execution.
- **Warm:** median of measured `plan()` calls in that child after warmup calls; raw samples retained. Self uses 0 warmups and 2 measured runs (cost bound); other fixtures use 1 warmup and 3 measured runs.
- **Copied elements / bytes:** `copiedElements` is a source-level count of list slots copied or constructed by explicit prototype operations (`slice`, `concat`, `reverse`, `flatten`, vector path nodes, tail chunk/spine slots and output materialisation where applicable). It is **not** V8 allocator instrumentation. `copiedBytesEstimate = copiedElements * 8` assumes 8-byte reference slots; it is an **estimate**, not measured heap bytes.
- **Fuel and allocations:** measured `plan()` metrics for the SIMON prototype evaluation, including prototype state-record updates and final summary export.
- **Offline limit override:** fixture-derived trace arrays exceed the default 65,536-byte action payload. The offline benchmark driver locally overrides `maxActionPayloadBytes` to 12,000,000; `DEFAULT_LIMITS` (including 65,536), reader/live limits and permissions are unchanged.
- **Branch rows** include base construction and updates; no separate update-only timer is claimed.
- **Tiny/empty/bounds probes** are single in-process calls for contract coverage; they are not cold/warm benchmark rows.
- **Pending domain:** public pending handlers run a shared validation pre-pass (integer `0..7` pushes, no underflow); the benchmark driver validates fixture traces before the child and uses prevalidated bench replay handlers, so prevalidation is excluded from timed replay. `collection-report.json` was regenerated with domain metadata and prevalidated bench replay.
- **Index domain:** public index handlers validate depth sequences before replay; the benchmark driver validates fixture index traces before the child and uses prevalidated bench replay handlers, so prevalidation is excluded from timed replay.
- **Branch domain:** public branch handlers require integer size `n >= 0` and integer updates `0 <= u <= n`; the benchmark driver validates branch traces before the child and uses prevalidated bench replay handlers, so prevalidation is excluded from timed replay.

Environment: Node `v24.22.3`, V8 `13.6.233.17-node.63`, win32 x64, AMD Ryzen 9 3900X 12-Core (24 logical CPUs), 34,265,292,800 bytes memory. Trace preparation took 20,410 ms in the report run; report generation took about 157 s including trace preparation.

## Self results (all rows in `collection-report.json`)

Copies are elements; bytes are the 8-byte estimate; fuel/allocations are measured; ms are cold / warm median. This report was regenerated after the bounds/copy repair with prevalidated bench replay (prevalidation excluded from timed replay).

| Workload | Strategy | OK | Copied elems | Bytes est. | Fuel | Allocs | Cold ms | Warm ms |
|---|---|---|---:|---:|---:|---:|---:|---:|
| pending | existing | yes | 11,768,034 | 94,144,272 | 19,703,369 | 458,534 | 1922.907 | 1839.815 |
| pending | tail-stack | yes | 2,024,976 | 16,199,808 | 20,244,723 | 1,537,181 | 2598.338 | 2735.439 |
| pending | small-flat | **no** (`CAPACITY_EXCEEDED` at >64) | 22,324* | 178,592* | 205,323 | 3,225 | 112.679 | 106.198 |
| pending | vector32 | yes | 12,535,596 | 100,284,768 | 58,138,671 | 3,975,876 | 7128.914 | 7657.868 |
| index | existing | yes | 4,117,421 | 32,939,368 | 6,610,684 | 240,192 | 544.798 | 528.985 |
| index | tail-stack | yes | 960,718 | 7,685,744 | 6,790,043 | 504,684 | 898.590 | 881.556 |
| index | small-flat | **no** (`CAPACITY_EXCEEDED` at >64) | 94,673* | 757,384* | 215,131 | 7,930 | 53.651 | 47.505 |
| index | vector32 | yes | 4,149,654 | 33,197,232 | 23,895,892 | 1,614,846 | 2927.390 | 3062.532 |
| append | existing | **no** (`FUEL_EXHAUSTED`) | — | — | 150,016,607 | 69,148 | 684.322 | — |
| append | builder | yes | 30,081 | 240,648 | 752,120 | 90,254 | 141.049 | 114.338 |
| append | tail-stack-reverse | yes | 2,085,864 | 16,686,912 | 3,836,366 | 182,384 | 303.223 | 287.711 |
| append | vector32 | yes | 2,500,713 | 20,005,704 | 10,928,365 | 750,097 | 1295.832 | 1370.581 |
| append | small-flat | **no** (`CAPACITY_EXCEEDED`) | 0 | 0 | 75 | 6 | 3.466 | 0.228 |
| branch | existing | yes | 19,281,793 | 154,254,344 | 20,026,401 | 92,305 | 841.078 | 774.853 |
| branch | tail-stack | yes | 3,237,028 | 25,896,224 | 4,907,579 | 185,965 | 341.259 | 317.654 |
| branch | small-flat | **no** (`CAPACITY_EXCEEDED`) | 0 | 0 | 81 | 6 | 3.503 | 0.229 |
| branch | vector32 | yes | 2,499,866 | 19,998,928 | 10,888,943 | 757,263 | 1277.875 | 1381.812 |

\* Partial copies before the capacity refusal; not a completed collection.

Self naive append formula estimate: `30081*30082/2 = 452,448,321` copied slots (3,619,586,568 bytes at 8 bytes/slot), **estimated** because the run exhausted the local 150M fuel budget before completion.

## Equal-token shallow vs deep

The two fixtures have 135 significant tokens each; deep nesting is the adversarial case.

| Workload | Strategy | Shallow copies / fuel / warm ms | Deep copies / fuel / warm ms | Deep/shallow copies |
|---|---|---:|---:|---:|
| pending | existing | 11,980 / 62,508 / 14.705 | 1,906,180 / 2,042,976 / 122.158 | 159.11× |
| pending | tail-stack | 10,591 / 126,114 / 24.909 | 45,003 / 359,473 / 62.728 | 4.25× |
| pending | small-flat | 11,980 / 67,526 / 17.625 | refused (`CAPACITY_EXCEEDED`) | — |
| pending | vector32 | 53,905 / 346,367 / 57.506 | 115,879 / 873,133 / 115.146 | 2.15× |
| index | existing | 3,975 / 18,449 / 4.571 | 823,045 / 879,603 / 35.709 | 207.06× |
| index | tail-stack | 3,010 / 26,821 / 7.431 | 17,829 / 110,648 / 16.967 | 5.92× |
| index | small-flat | 3,975 / 20,018 / 4.771 | refused (`CAPACITY_EXCEEDED`) | — |
| index | vector32 | 5,201 / 113,427 / 25.699 | 64,896 / 474,379 / 71.672 | 12.48× |
| append | existing | 16,290 / 23,243 / 1.565 | 206,403 / 230,912 / 5.525 | 12.67× |
| append | builder | 180 / 4,595 / 1.180 | 642 / 16,145 / 3.162 | 3.57× |
| append | tail-stack-reverse | 1,944 / 12,581 / 2.283 | 7,588 / 45,108 / 9.662 | 3.90× |
| append | vector32 | 5,114 / 55,834 / 10.665 | 27,728 / 208,312 / 37.584 | 5.42× |
| branch | existing | 2,425 / 7,321 / 2.325 | 32,731 / 50,035 / 7.141 | 13.50× |
| branch | tail-stack | 1,917 / 12,631 / 3.213 | 9,049 / 47,245 / 8.604 | 4.72× |
| branch | vector32 | 5,187 / 56,794 / 17.605 | 29,121 / 213,604 / 34.015 | 5.61× |

Full repeat-4/8/16/32 rows are in `collection-report.json`; they show the same pattern: existing copies grow with stack depth, tail-stack is competitive mainly at high depth, and vector32 path copy is too heavy for tiny/shallow collections.

## Contract, bounds and branching

`collection-check.mjs` passes all checks:

- **Order:** pending stack order, index stack truncation/order, append output order and branch update order match independent JS reference stacks/lists for small and fixture-derived traces.
- **Persistence:** branch updates return new versions while old items, old sums and old sizes remain unchanged; tested at sizes 5, 10, 64 and 1,025 (the last crosses the 32×32 vector boundary).
- **Empty:** empty index, append, branch and bounds cases return size 0, top `-1`, zero sums and empty items for every strategy.
- **Bounds:** `-1` and `n` return `-1`; `0` and `n-1` return the expected values; zero-length bounds return `-1`.
- **Capacity:** `small-flat` accepts 64 elements and refuses 65 in pending, index, append, branch and bounds; pending deep and self index traces refuse with `CAPACITY_EXCEEDED`.
- **Builder/reversal:** `builder` counts one output slot per element; tail-stack reverse still copies output slots and reports them.
- **Pending domain:** `[8]` refuses `PENDING_PUSH_OUT_OF_RANGE`, `[0,0]` refuses `PENDING_UNDERFLOW`, and `[7]` is accepted with order `[2..8]` for all four strategies; JS `validatePendingOps` agrees and all fixture traces have `domainValid: true`.
- **Index domain:** `[0,2]`, `[1]`, `[-1]`, `[0,1,3]` and non-integer depths refuse `INDEX_DEPTH_OUT_OF_RANGE` for all four strategies; `[0,1,2]` is valid and tail-stack copies 17; independent JS `expectedTailIndexCopies` matches all fixture rows including self 960,718 and deep 17,829.
- **Branch domain:** `[2,3]`, `[0,1]`, negative/non-integer updates and invalid sizes refuse consistently; valid cases compute old/new sums from actual contents independently; `[5,5]` yields newSum 5,000,010; `refBranch` uses actual writes and sums.

## Findings (no adoption)

1. **Append-only output should keep using the existing builder.** `collect_steps` on self used 30,081 copied slots, 752,120 fuel and 90,254 allocations at 114.3 ms warm; naive `concat` append exhausted 150M fuel before completing and would copy an estimated 452M slots; tail-stack reverse still copied 2.09M slots (the final flatten/reverse) and vector32 2.50M path slots. A reverse of a copying array is not a free builder.
2. **Persistent tail stack is conditionally useful for deep LIFO stacks.** On equal-token deep pending it cut copied slots from 1,906,180 to 45,003 (42×), fuel from 2.04M to 0.36M and warm time from 122.2 ms to 62.7 ms; deep index copied slots fell from 823,045 to 17,829 (46×) and fuel from 879,603 to 110,648. But on self pending it had fewer copies (2.02M vs 11.77M) while **more** fuel (20.24M vs 19.70M), allocations (1.54M vs 0.46M) and warm time (2,735 ms vs 1,840 ms); on self index it had fewer copies (960,718 vs 4,117,421) but slightly more fuel (6.79M vs 6.61M) and slower warm time (882 ms vs 529 ms). Chunk-spine/record overhead, truncation pops and the slice copy in `ts_set_top` are measured costs, not free structural sharing.
3. **Small flat lists win only where bounded.** For tiny lists and shallow stacks (`small-flat` matches `existing` copies/fuel with a capacity check), small-flat is the simplest choice; it is unsuitable for self pending (max depth 238), self index (max depth 118) and deep nesting (1,349 / 641) and refuses explicitly rather than silently degrading.
4. **32-way vector is not warranted for these compiler stacks or append-only output.** It copies path nodes on every append (self pending 12.54M copies, 58.1M fuel, 7.66 s warm) and its fixed 4-level overhead dominates small/shallow lists. It reduced self branch copied slots (2.50M vs 19.28M) and fuel (10.89M vs 20.03M) versus existing, but warm time was worse (1,382 ms vs 775 ms). On repeat-32 branch it reduced copies (83,610 vs 193,623) but fuel (533,548 vs 235,703) and warm time (75.3 ms vs 19.5 ms) were worse. A future large random-access/update workload would need its own evidence before adopting a vector.
5. **No adoption proposed.** The measured evidence supports keeping the accepted parser/index/resolver operations for now, reusing `collect_steps` builders for append-only output, and considering a bounded flat/specialised stack only in a separately reviewed change with a workload that justifies its overhead.

## Adversarial case

`equal-token-deep` has the same 135 significant tokens as `equal-token-shallow` but 641 index depth and 1,349 pending depth. `small-flat` refuses it with `CAPACITY_EXCEEDED`; `existing` copies 1.91M pending slots / 823k index slots; `tail-stack` reduces those to 45k / 17,829 while vector32 copies 116k / 65k. Separately, naive append on self refuses `FUEL_EXHAUSTED` at 150,016,607 fuel, while builder completes with 752,120 fuel. Both are retained in the report and checks.

## Limitations

- Offline experiments only; accepted `parse.simon`, `resolver.simon`, `engine.mjs`, `src/`, reader budgets, host permissions and TypeScript reference are unchanged.
- The offline driver locally overrides `maxActionPayloadBytes` to 12,000,000 for trace events; `DEFAULT_LIMITS` and reader/live limits remain unchanged.
- Pending traces carry numeric push counts, not rule-name strings; index frames are encoded as `id*100000+next`; payload field overhead is intentionally excluded to isolate collection operations.
- `copiedElements` is source-level slot accounting, not allocator bytes; `copiedBytesEstimate` assumes 8-byte slots and is an estimate. GC and object/array headers are excluded.
- Builder append counts `n` output slots once; internal host-array pushes are not counted as explicit copies but are charged by measured fuel/allocations.
- Self naive append copied count is a formula estimate; the measured run refused at local fuel budget.
- Cold timing is the first plan call in a fresh child after program compile; warm timing uses 2 measured samples for self and 3 for other fixtures; wall time is sensitive to JIT/GC/load.
- Peak memory is not measured in this packet; no adoption or shared runtime change is proposed.
- `collection-report.json` was regenerated after the bounds/copy repair; public pending/index/branch handlers validate domains, the benchmark driver validates before the child and prevalidated bench replay handlers exclude prevalidation from timed replay. Tail-stack index copy counts include the slice copy in `ts_set_top`. Valid rows remain comparable and the report includes domain metadata.

## Commands

```sh
npm ci
npm run build
node examples/plusplus/self/collection-experiments.mjs --output examples/plusplus/self/collection-report.json
node examples/plusplus/self/collection-check.mjs
```

Run `npm test` separately from the benchmark. The report and new files use CRLF in the working tree.
