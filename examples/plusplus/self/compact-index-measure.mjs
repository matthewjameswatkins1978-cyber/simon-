// Offline measurement driver for the optional PI-SIMON-008B compact index codec.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus, arch, platform, release, totalmem } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lookup, outline, parseSource } from "./engine.mjs";
import { profileCases } from "./profile-fixtures.mjs";
import {
  COLUMN_BYTES_PER_NODE,
  COLUMN_ORDER,
  COLUMN_SPECS,
  COMPACT_BYTE_ORDER,
  COMPACT_BYTE_ORDER_CODE,
  COMPACT_INDEX_FORMAT,
  COMPACT_INDEX_VERSION,
  COMPACT_MAGIC,
  HEADER_BYTES,
  KIND_DICTIONARY,
  KIND_DICTIONARY_VERSION,
  NAME_SENTINEL,
  NODE_FIELDS,
  ROOT_SENTINEL,
  compactIndexPolicy,
  decodeCompactIndex,
  encodeCompactIndex,
  inspectCompactIndex,
  sourceIdentity,
  tokenIdentity,
} from "./compact-index.mjs";

export const compactReportFormat = "pi-simon-008b-compact-index-report-v1";
export const compactFixtureFormat = "pi-simon-008b-compact-fixtures-v1";
export const acceptedBase = "5a13767373e2dcdc5f0c6633053f62cb5d1cc738";
const scriptFile = fileURLToPath(import.meta.url);
const root = resolve(dirname(scriptFile), "../../..");
const readSelf = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const normalizeLf = (text) => text.replace(/\r\n/g, "\n");

export const unicodeFixtureSource = "// 🎵 café 😀\nfn note()->text {\n  \"🎵 café \\u12AB\"\n}\n";

export function measurementCases() {
  const profile = profileCases();
  const byId = new Map(profile.map((item) => [item.id, item]));
  return [
    { id: "self", kind: "self", source: byId.get("self").source, normalization: "CRLF preserved from accepted profile fixture" },
    { id: "score", kind: "example", source: normalizeLf(readSelf("../score.simon")), normalization: "LF-normalized score.simon" },
    { id: "branches", kind: "example", source: normalizeLf(readSelf("../branches.simon")), normalization: "LF-normalized branches.simon" },
    { id: "equal-token-shallow", kind: "fixture", source: byId.get("equal-token-shallow").source, normalization: "accepted profile fixture" },
    { id: "equal-token-deep", kind: "fixture", source: byId.get("equal-token-deep").source, normalization: "accepted profile fixture" },
    { id: "unicode", kind: "fixture", source: unicodeFixtureSource, normalization: "literal Unicode fixture" },
    { id: "empty", kind: "fixture", source: "", normalization: "literal empty source" },
  ];
}

export function acceptedCorpusExamples() {
  const ids = spawnSync("git", ["ls-files", "-z", "examples"], { cwd: root, encoding: "utf8" });
  if (ids.status !== 0) throw Error("git ls-files failed: " + (ids.stderr || ""));
  const files = String(ids.stdout).split("\0").filter((id) => id.endsWith(".simon")).sort();
  const accepted = [];
  for (const id of files) {
    const source = normalizeLf(readFileSync(resolve(root, id), "utf8"));
    const parsed = parseSource(source);
    if (parsed.ok && parsed.index.valid) accepted.push({ id, source, parsed });
  }
  return accepted;
}

function median(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round(value) {
  return Number(value.toFixed(4));
}

function timingSummary(samples) {
  return {
    runs: samples.length,
    samplesMs: samples.map(round),
    medianMs: round(median(samples)),
    minMs: round(Math.min(...samples)),
    maxMs: round(Math.max(...samples)),
  };
}

function timed(fn) {
  const start = performance.now();
  const value = fn();
  return { ms: performance.now() - start, value };
}

function probeOffsets(source, index) {
  const offsets = new Set([0, source.length, Math.floor(source.length / 2)]);
  const nodes = index.nodes;
  const picks = nodes.length === 0
    ? []
    : [0, Math.floor(nodes.length / 2), nodes.length - 1];
  for (const i of picks) {
    const node = nodes[i];
    offsets.add(node.start);
    offsets.add(Math.min(source.length, node.start + Math.floor((node.end - node.start) / 2)));
    offsets.add(node.end);
  }
  return [...offsets].filter((offset) => Number.isInteger(offset) && offset >= 0 && offset <= source.length).sort((a, b) => a - b);
}

function measureLookup(index, source, offsets, runs, warmups) {
  for (let i = 0; i < warmups; i++) for (const offset of offsets) lookup(index, source, offset);
  const samples = [];
  let results = [];
  for (let run = 0; run < runs; run++) {
    const t = timed(() => offsets.map((offset) => lookup(index, source, offset)));
    samples.push(t.ms);
    results = t.value;
  }
  return { timing: timingSummary(samples), results };
}

function measureOutline(index, source, runs, warmups) {
  for (let i = 0; i < warmups; i++) outline(index, source);
  const samples = [];
  let results = [];
  for (let run = 0; run < runs; run++) {
    const t = timed(() => outline(index, source));
    samples.push(t.ms);
    results = t.value;
  }
  return { timing: timingSummary(samples), results };
}

function memoryProbe(caseId) {
  const item = measurementCases().find((row) => row.id === caseId);
  if (!item) throw Error("Unknown memory case: " + caseId);
  const parsed = parseSource(item.source);
  if (!parsed.ok) throw Error("Memory case failed parse: " + caseId);
  if (typeof global.gc === "function") global.gc();
  const baseline = process.memoryUsage();
  const encoded = encodeCompactIndex(parsed.index, parsed.tokens, item.source);
  if (typeof global.gc === "function") global.gc();
  const afterEncode = process.memoryUsage();
  const decoded = decodeCompactIndex(encoded, { source: item.source, tokens: parsed.tokens });
  assert.deepStrictEqual(decoded, parsed.index, "memory probe roundtrip " + caseId);
  if (typeof global.gc === "function") global.gc();
  const afterDecode = process.memoryUsage();
  return {
    caseId,
    method: "fresh Node child with --expose-gc; parseSource before baseline; global.gc before baseline, after encode, and after decode; heapUsed deltas include retained encoded buffer and decoded index; maxRSS is process peak including startup/bootstrap compile/parse baseline",
    gcAvailable: typeof global.gc === "function",
    baselineHeapUsedBytes: baseline.heapUsed,
    afterEncodeHeapUsedBytes: afterEncode.heapUsed,
    afterDecodeHeapUsedBytes: afterDecode.heapUsed,
    encodedHeapDeltaBytes: afterEncode.heapUsed - baseline.heapUsed,
    encodedAndDecodedHeapDeltaBytes: afterDecode.heapUsed - baseline.heapUsed,
    encodedBufferBytes: encoded.byteLength,
    maxRSSKiB: process.resourceUsage().maxRSS,
  };
}

function runMemoryProbeChild(caseId) {
  const child = spawnSync(process.execPath, ["--expose-gc", scriptFile, "--memory-case", caseId], {
    encoding: "utf8",
    timeout: 300000,
  });
  if (child.error) throw child.error;
  if (child.status !== 0) throw Error("Memory probe failed for " + caseId + ": " + (child.stderr || child.stdout));
  const line = String(child.stdout).trim().split(/\r?\n/).filter(Boolean).pop();
  return JSON.parse(line);
}

function measureCase(item, options) {
  const parsed = parseSource(item.source);
  if (!parsed.ok) throw Error("Measurement case failed parse: " + item.id);
  const index = parsed.index;
  const tokens = parsed.tokens;
  const source = item.source;
  const encoded = encodeCompactIndex(index, tokens, source);
  const meta = inspectCompactIndex(encoded);
  const decoded = decodeCompactIndex(encoded, { source, tokens });
  assert.deepStrictEqual(decoded, index, item.id + " compact roundtrip");
  const ordinaryJsonIndexBytes = Buffer.byteLength(JSON.stringify(index), "utf8");

  for (let i = 0; i < options.warmups; i++) {
    encodeCompactIndex(index, tokens, source);
    decodeCompactIndex(encoded, { source, tokens });
  }
  const encodeSamples = [];
  const decodeSamples = [];
  for (let i = 0; i < options.runs; i++) {
    encodeSamples.push(timed(() => encodeCompactIndex(index, tokens, source)).ms);
    decodeSamples.push(timed(() => decodeCompactIndex(encoded, { source, tokens })).ms);
  }
  const encodeTiming = timingSummary(encodeSamples);
  const decodeTiming = timingSummary(decodeSamples);

  const offsets = probeOffsets(source, index);
  const originalLookup = measureLookup(index, source, offsets, options.runs, options.warmups);
  const decodedLookup = measureLookup(decoded, source, offsets, options.runs, options.warmups);
  assert.deepStrictEqual(decodedLookup.results, originalLookup.results, item.id + " lookup matches original index");
  const originalOutline = measureOutline(index, source, options.runs, options.warmups);
  const decodedOutline = measureOutline(decoded, source, options.runs, options.warmups);
  assert.deepStrictEqual(decodedOutline.results, originalOutline.results, item.id + " outline matches original index");

  const memory = options.measureMemory ? runMemoryProbeChild(item.id) : null;
  return {
    id: item.id,
    kind: item.kind,
    normalization: item.normalization,
    sourceBytes: Buffer.byteLength(source, "utf8"),
    sourceLengthUtf16: source.length,
    nodeCount: index.nodeCount,
    tokenCount: index.tokenCount,
    valid: index.valid,
    sourceIdentity: sourceIdentity(source),
    tokenIdentity: tokenIdentity(tokens),
    storage: {
      ordinaryJsonIndexBytes,
      ordinaryJsonIndexKiB: round(ordinaryJsonIndexBytes / 1024),
      compactTotalBytes: encoded.length,
      metadataBytes: meta.metadataBytes,
      headerBytes: meta.headerBytes,
      errorMetadataBytes: meta.errorMetadataBytes,
      paddingBytes: meta.paddingBytes,
      columnBytes: meta.columnBytes,
      columnBytesPerNode: COLUMN_BYTES_PER_NODE,
      savingsBytes: ordinaryJsonIndexBytes - encoded.length,
      compactToJsonRatio: round(encoded.length / Math.max(1, ordinaryJsonIndexBytes)),
      savingsPercent: round((1 - encoded.length / Math.max(1, ordinaryJsonIndexBytes)) * 100),
      shouldUseCompact: encoded.length < ordinaryJsonIndexBytes,
    },
    encode: encodeTiming,
    decode: decodeTiming,
    lookup: {
      method: "engine lookup(index, source, offset) over fixed probe offsets, original vs decoded index; outline(index, source) also compared",
      probeOffsets: offsets,
      offsetCount: offsets.length,
      original: originalLookup.timing,
      decoded: decodedLookup.timing,
      matches: true,
      decodePlusDecodedLookupMedianMs: round(decodeTiming.medianMs + decodedLookup.timing.medianMs),
      outlineOriginal: originalOutline.timing,
      outlineDecoded: decodedOutline.timing,
      outlineMatches: true,
    },
    memory,
  };
}

function measureAggregate(options) {
  const accepted = acceptedCorpusExamples();
  const encodedRows = [];
  let ordinaryJsonIndexBytes = 0;
  let compactTotalBytes = 0;
  let metadataBytes = 0;
  let errorMetadataBytes = 0;
  let paddingBytes = 0;
  let columnBytes = 0;
  let nodeCount = 0;
  let tokenCount = 0;
  for (const item of accepted) {
    const index = item.parsed.index;
    const encoded = encodeCompactIndex(index, item.parsed.tokens, item.source);
    const meta = inspectCompactIndex(encoded);
    assert.deepStrictEqual(decodeCompactIndex(encoded, { source: item.source, tokens: item.parsed.tokens }), index, item.id + " aggregate roundtrip");
    ordinaryJsonIndexBytes += Buffer.byteLength(JSON.stringify(index), "utf8");
    compactTotalBytes += encoded.length;
    metadataBytes += meta.metadataBytes;
    errorMetadataBytes += meta.errorMetadataBytes;
    paddingBytes += meta.paddingBytes;
    columnBytes += meta.columnBytes;
    nodeCount += index.nodeCount;
    tokenCount += index.tokenCount;
    encodedRows.push({ index, tokens: item.parsed.tokens, source: item.source, encoded });
  }
  for (let i = 0; i < options.warmups; i++) {
    for (const row of encodedRows) {
      encodeCompactIndex(row.index, row.tokens, row.source);
      decodeCompactIndex(row.encoded, { source: row.source, tokens: row.tokens });
    }
  }
  const encodeSamples = [];
  const decodeSamples = [];
  for (let run = 0; run < options.runs; run++) {
    const e = timed(() => {
      for (const row of encodedRows) encodeCompactIndex(row.index, row.tokens, row.source);
    });
    encodeSamples.push(e.ms);
    const d = timed(() => {
      for (const row of encodedRows) decodeCompactIndex(row.encoded, { source: row.source, tokens: row.tokens });
    });
    decodeSamples.push(d.ms);
  }
  return {
    acceptedExamples: accepted.length,
    fileIds: accepted.map((item) => item.id),
    nodeCount,
    tokenCount,
    storage: {
      ordinaryJsonIndexBytes,
      compactTotalBytes,
      metadataBytes,
      errorMetadataBytes,
      paddingBytes,
      columnBytes,
      savingsBytes: ordinaryJsonIndexBytes - compactTotalBytes,
      compactToJsonRatio: round(compactTotalBytes / Math.max(1, ordinaryJsonIndexBytes)),
      savingsPercent: round((1 - compactTotalBytes / Math.max(1, ordinaryJsonIndexBytes)) * 100),
      shouldUseCompact: compactTotalBytes < ordinaryJsonIndexBytes,
    },
    encode: timingSummary(encodeSamples),
    decode: timingSummary(decodeSamples),
  };
}

export function runCompactIndexMeasure(options = {}) {
  const opts = {
    runs: 5,
    warmups: 1,
    measureMemory: true,
    measureAggregate: true,
    cases: null,
    ...options,
  };
  if (!Number.isSafeInteger(opts.runs) || opts.runs < 1) throw Error("runs must be a positive integer");
  if (!Number.isSafeInteger(opts.warmups) || opts.warmups < 1) throw Error("warmups must be a positive integer");
  const all = measurementCases();
  const requested = opts.cases?.length ? new Set(opts.cases) : null;
  const cases = requested ? all.filter((item) => requested.has(item.id)) : all;
  for (const id of requested ?? []) {
    if (!all.some((item) => item.id === id)) throw Error("Unknown case: " + id);
  }
  const caseReports = cases.map((item) => measureCase(item, opts));
  const aggregate = opts.measureAggregate ? measureAggregate(opts) : null;
  const empty = caseReports.find((item) => item.id === "empty") ?? null;
  const selfReport = caseReports.find((item) => item.id === "self") ?? null;
  const savingsObserved = Boolean(selfReport && selfReport.storage.savingsBytes > 0 && (!aggregate || aggregate.storage.savingsBytes > 0));
  const cpuList = cpus();
  return {
    format: compactReportFormat,
    fixtureFormat: compactFixtureFormat,
    acceptedBase,
    node: process.version,
    runtime: {
      node: process.version,
      platform: platform(),
      architecture: arch(),
      osRelease: release(),
      cpuModel: cpuList[0]?.model ?? "unknown",
      cpuCount: cpuList.length,
      totalMemoryBytes: totalmem(),
      v8Version: process.versions.v8,
    },
    config: {
      runsPerCase: opts.runs,
      warmupsPerCase: opts.warmups,
      measuredMemory: opts.measureMemory,
      measuredAggregate: opts.measureAggregate,
    },
    codec: {
      format: COMPACT_INDEX_FORMAT,
      version: COMPACT_INDEX_VERSION,
      magic: COMPACT_MAGIC,
      byteOrder: COMPACT_BYTE_ORDER,
      byteOrderCode: COMPACT_BYTE_ORDER_CODE,
      kindDictionaryVersion: KIND_DICTIONARY_VERSION,
      kindDictionary: KIND_DICTIONARY,
      kindDictionaryLength: KIND_DICTIONARY.length,
      headerBytes: HEADER_BYTES,
      columnOrder: COLUMN_ORDER,
      columnSpecs: COLUMN_SPECS,
      columnBytesPerNode: COLUMN_BYTES_PER_NODE,
      rootSentinel: ROOT_SENTINEL,
      nameSentinel: NAME_SENTINEL,
      nodeFields: NODE_FIELDS,
      sourceIdentity: "UTF-16LE SHA-256 plus uint32 UTF-16 length",
      tokenIdentity: "canonical token-table JSON v1 SHA-256 plus uint32 token count",
      policy: compactIndexPolicy,
    },
    methods: {
      timing: "performance.now() wall-clock; one warmup + five measured runs per encode/decode; lookup/outline also one warmup + five measured runs over fixed probe offsets",
      storageBaseline: "ordinary JSON baseline is UTF-8 Buffer.byteLength(JSON.stringify(parseSource(text).index)); compact total includes fixed 92-byte header, error metadata/padding, and eight columns",
      sourceNormalization: "self uses accepted CRLF profile fixture; score/branches and accepted corpus examples are LF-normalized for reproducible report bytes; codec itself is exact for supplied source bytes/code units",
      memory: "fresh Node child with --expose-gc; maxRSS includes process/startup/bootstrap parse baseline; heap deltas measure retained encoded buffer and decoded index after GC",
      lookup: "engine lookup(index, source, offset) and outline(index, source) on original vs decoded index; decoded results must deep-equal original",
    },
    cases: caseReports,
    aggregate,
    adversarialCase: empty
      ? {
          id: "empty",
          note: "Empty source has zero nodes, so the 92-byte fixed header/metadata makes compact storage larger than ordinary JSON; the codec remains optional and is only beneficial when compactTotalBytes < ordinaryJsonIndexBytes.",
          ordinaryJsonIndexBytes: empty.storage.ordinaryJsonIndexBytes,
          compactTotalBytes: empty.storage.compactTotalBytes,
          savingsBytes: empty.storage.savingsBytes,
          shouldUseCompact: empty.storage.shouldUseCompact,
        }
      : null,
    decision: {
      optional: compactIndexPolicy.optional,
      wiredIntoDefault: compactIndexPolicy.wiredIntoDefault,
      ordinaryJsonDefault: compactIndexPolicy.ordinaryJsonDefault,
      savingsObservedOnSelfAndCorpus: savingsObserved,
      emptyInputShowsOverhead: empty ? empty.storage.savingsBytes < 0 : null,
      note: "Do not replace ordinary JSON globally: empty/tiny indexes can be larger with fixed metadata, while non-trivial indexes save substantial space; keep the codec opt-in.",
    },
    limitations: [
      "Compact storage is a prototype offline codec; parseSource/index output and ordinary JSON remain the default and are unchanged.",
      "Source identity uses UTF-16LE SHA-256 plus length; token identity uses canonical token fields including kinds, spellings, values, spans, lines and error metadata.",
      "Kind dictionary is fixed format version 1 (49 parser node kinds); unknown kind IDs or dictionary version changes are rejected.",
      "Metadata includes 92-byte header plus variable error strings/padding; fixed header overhead can exceed JSON savings for empty/tiny indexes.",
      "Decode derives dense IDs, aliases and source bounds from the matching token table; stale tokens or stale source are rejected by identity hashes.",
      "Encode/decode timing includes identity hashing and full decoded node allocation; lookup timing measures existing engine lookup/outline on original vs decoded indexes.",
      "Memory probe uses child maxRSS including startup/bootstrap compile and heap delta after GC; not an exact per-allocation profile.",
      "No production integration, reader-limit change, permission change or reference implementation change.",
    ],
  };
}

function parseCli(argv) {
  const opts = {};
  const value = (name) => {
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === name && i + 1 < argv.length) return argv[i + 1];
      if (argv[i].startsWith(name + "=")) return argv[i].slice(name.length + 1);
    }
    return undefined;
  };
  const runs = value("--runs");
  if (runs !== undefined) opts.runs = Number(runs);
  const warmups = value("--warmups");
  if (warmups !== undefined) opts.warmups = Number(warmups);
  const cases = value("--cases");
  if (cases !== undefined) opts.cases = cases.split(",").map((item) => item.trim()).filter(Boolean);
  if (argv.includes("--no-memory")) opts.measureMemory = false;
  if (argv.includes("--no-aggregate")) opts.measureAggregate = false;
  const caseValue = value("--memory-case");
  if (caseValue !== undefined) opts.memoryCase = caseValue;
  const output = value("--output");
  if (output !== undefined) opts.output = output;
  return opts;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  try {
    const cli = parseCli(process.argv.slice(2));
    if (cli.memoryCase) {
      process.stdout.write(JSON.stringify(memoryProbe(cli.memoryCase)) + "\n");
    } else {
      const report = runCompactIndexMeasure(cli);
      const json = JSON.stringify(report, null, 2) + "\n";
      if (cli.output) writeFileSync(resolve(cli.output), json);
      else process.stdout.write(json);
    }
  } catch (error) {
    process.stderr.write((error && error.stack) || String(error) + "\n");
    process.exitCode = 1;
  }
}
