# PI-SIMON-008B — Compact syntax storage

Accepted base: `5a13767373e2dcdc5f0c6633053f62cb5d1cc738` (`pi/simon-008a-profile`).

This packet prototypes an **optional** offline compact codec for the source-linked syntax index. Ordinary JSON indexes, `parseSource`, the event verifier, the TypeScript reference, reader budgets, host permissions and default behaviour are unchanged. The codec is not imported by the production driver or parser.

## Reproduction

```sh
npm ci
npm run build
node examples/plusplus/self/compact-index-measure.mjs --output examples/plusplus/self/compact-index-report.json
node examples/plusplus/self/compact-index-check.mjs
```

The measurement driver runs five measured samples after one warmup per encode/decode, plus five lookup/outline samples and fresh child-process memory probes. The packet check validates the codec directly, round-trips self, all five fixtures and all 89 accepted tracked `.simon` examples, and validates the report.

## Format

- Format: `pi-simon-008b-compact-index-v1`, magic bytes `SICB` (`0x53 0x49 0x43 0x42`).
- Version: `1` (`uint16`, little-endian). Byte-order code: `1` = little-endian. Flags bit 0 stores index `valid`; all other bits must be zero.
- Kind dictionary: version `1`, fixed sorted list of the 49 parser node kinds (`Alias` through `WildcardPattern`); node `kindId` is a `uint16` index into it.
- Header is 92 bytes: magic (4), version (2), byte order (1), flags (1), kind dictionary version (2), error count (2), root signed sentinel (4, `-1`), node count (4), token count (4), source length in UTF-16 units (4), source SHA-256 (32, UTF-16LE bytes), token-table SHA-256 (32, canonical token JSON v1).
- After the header: error metadata as `errorCount` entries of `uint32` byte length followed by UTF-8 bytes, then zero padding to a 4-byte boundary.
- Columns start after metadata and contain **30 bytes per node**, in this order:
  - `parent` int32 (signed root sentinel `-1`)
  - `order` uint32
  - `depth` uint32
  - `startToken` uint32
  - `endToken` uint32
  - `nameStart` int32 (signed sentinel `-1` for unnamed)
  - `nameEnd` int32 (signed sentinel `-1` for unnamed)
  - `kindId` uint16

Dense `id`, `kind`, `childOrder`, `tokenStart`/`tokenEnd`, `start` and `end` are derived on decode: `id` is the dense column position, `kind` is the dictionary entry, `childOrder = order`, token aliases equal the token columns, `start = tokens[startToken].start`, and `end = tokens[endToken - 1].end`. Every node field is restored exactly.

## Validation

Decode validates all lengths and ranges **before** allocating the node array:

- header truncation/magic/version/byte order/flags/dictionary version/root sentinel;
- declared node/token/source lengths against the supplied source and token table;
- source and token identity SHA-256 (stale source or stale token table rejects with `STALE_SOURCE`/`STALE_TOKENS`);
- exact total length (truncated columns and trailing bytes reject);
- error metadata truncation, padding, and UTF-8 validity;
- per-node kind ID, parent precedes child, sibling order sequence, parent-consistent depth, token ranges within the non-EOF table, and name sentinel/range/token-boundary alignment.

Encode validates the index and token table before writing any buffer, rejecting malformed metadata, extra/missing node fields, wrong dense IDs/aliases, invalid parents/orders/depths, token/source bounds, name ranges, unknown kinds, stale token counts and non-string errors.

Both directions check token spellings against the source and require an active parent in preorder. Child spans stay within their parent and siblings cannot overlap. Diagnostic text preserves a leading Unicode byte order mark. Encoding rejects unpaired surrogates in UTF-8 diagnostics.

## Round-trip coverage

`compact-index-check.mjs` verifies every node field, all aliases, derived source bounds and source slices for:

- self `parse.simon` (30,081 nodes, 12,795 tokens including EOF);
- all five tracked fixtures under `examples/plusplus/self/fixtures`;
- all 89 accepted tracked `.simon` examples (189,057 nodes, 73,796 tokens); the 44 rejected corpus paths are not index-bearing;
- literal Unicode source with emoji/surrogate pairs and escapes;
- empty source (0 nodes, 1 EOF token);
- rejected empty index with error metadata.

Lookup and outline results on the decoded index match the original index. The check also covers stale source, stale tokens, every malformed header/column/metadata family, encoder validation, a quick driver smoke and the memory-probe child CLI.

## Measurements

Node `v24.22.3`, win32 x64, AMD Ryzen 9 3900X 12-Core Processor (24 logical CPUs), 34,265,292,800 bytes memory. Some verification ran concurrently, so elapsed times are illustrative. Full raw samples are in `compact-index-report.json`.

| Case | Nodes | JSON bytes | Compact bytes (incl. metadata) | Savings | Encode median ms | Decode median ms | Peak child RSS KiB |
|---|---:|---:|---:|---:|---:|---:|---:|
| `self` | 30,081 | 6,033,545 | 902,522 | 85.04% | 154.409 | 26.764 | 372,732 |
| `score` | 1,804 | 344,923 | 54,212 | 84.28% | 10.715 | 1.411 | 163,120 |
| `branches` | 682 | 128,568 | 20,552 | 84.01% | 4.097 | 0.921 | 155,280 |
| `equal-token-shallow` | 180 | 33,062 | 5,492 | 83.39% | 1.144 | 0.343 | 153,904 |
| `equal-token-deep` | 642 | 118,840 | 19,352 | 83.72% | 3.433 | 0.593 | 154,920 |
| `unicode` | 12 | 2,172 | 452 | 79.19% | 0.073 | 0.052 | 154,080 |
| `empty` | 0 | 76 | 92 | −21.05% | 0.015 | 0.015 | 152,580 |

**Accepted corpus aggregate (89 files):** 189,057 nodes, 73,796 tokens; ordinary JSON **36,928,712** bytes vs compact **5,679,898** bytes including **8,188** bytes metadata and **5,671,710** bytes columns; savings **31,248,814** bytes (**84.62%**). Five-run aggregate encode median **878.969 ms**, decode median **142.705 ms**.

**Self metadata breakdown:** 92-byte header, 0 error bytes/padding, 902,430 column bytes (30 × 30,081), total 902,522 bytes. Lookup over 12 probe offsets took 28.072 ms on the original and 25.872 ms on the decoded index. The sum of decode and lookup medians was 52.636 ms. Outline medians were 10.471 ms and 11.540 ms respectively. Results matched.

**Memory method:** fresh Node child with `--expose-gc`; `maxRSS` includes process startup, bootstrap compile and parse baseline. After garbage collection, the heap delta for the encoded self index was 136 bytes and the delta with the decoded index retained was 4,434,280 bytes. Heap deltas can be noisy.

## Optionality and adversarial case

**Empty input is the adversarial case:** zero nodes means ordinary JSON is only 76 bytes, while the fixed 92-byte header makes compact storage 16 bytes larger (21.05% overhead). The codec therefore remains opt-in and reports `shouldUseCompact` per case; only use compact storage when `compactTotalBytes < ordinaryJsonIndexBytes`. Non-trivial indexes in this corpus save ~79–85%.

A malformed huge declared node count (`0xffffffff`) is rejected as `TRUNCATED_COLUMNS` before allocating nodes, and a Unicode source with surrogate pairs retains exact UTF-16 offsets and source slices.

## Limitations

- Prototype offline codec only; `parseSource`, ordinary JSON indexes, the event verifier and the TypeScript reference are unchanged and default.
- Source identity uses UTF-16LE SHA-256 plus length; token identity uses canonical token fields (kind, spelling, value, spans, line, error metadata). Different source/token tables are rejected.
- Kind dictionary is fixed format version 1; adding a node kind requires a versioned dictionary update.
- Fixed metadata overhead can exceed JSON savings for empty/tiny indexes; keep the codec optional.
- Encode/decode timing includes identity hashing and full decoded node allocation; lookup timing uses existing engine `lookup`/`outline` on original vs decoded indexes.
- Peak memory is child `maxRSS` including startup/bootstrap parse baseline; heap deltas are GC-influenced, not a per-allocation profile.
- Report source normalization: self uses the accepted CRLF profile fixture; score/branches and accepted corpus examples are LF-normalized for reproducible report bytes. The codec itself is exact for supplied source code units.
- No reader-limit, permission, module-loading, reference or production integration changes.
