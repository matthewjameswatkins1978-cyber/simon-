// Packet-specific checks for PI-SIMON-008B compact index codec and report.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LIMITS } from "../../../dist/src/runtime.js";
import { limits, lookup, outline, parseSource } from "./engine.mjs";
import {
  COLUMN_BYTES_PER_NODE,
  COLUMN_ORDER,
  COMPACT_BYTE_ORDER,
  COMPACT_BYTE_ORDER_CODE,
  COMPACT_INDEX_FORMAT,
  COMPACT_INDEX_VERSION,
  COMPACT_MAGIC,
  HEADER_BYTES,
  HEADER_OFFSETS,
  INT32_MAX,
  KIND_DICTIONARY,
  KIND_DICTIONARY_VERSION,
  KIND_ID,
  NAME_SENTINEL,
  NODE_FIELDS,
  ROOT_SENTINEL,
  CompactIndexError,
  compactIndexPolicy,
  decodeCompactIndex,
  encodeCompactIndex,
  inspectCompactIndex,
  kindIdFor,
  sourceIdentity,
  tokenIdentity,
} from "./compact-index.mjs";
import {
  acceptedBase,
  acceptedCorpusExamples,
  compactReportFormat,
  measurementCases,
  runCompactIndexMeasure,
  unicodeFixtureSource,
} from "./compact-index-measure.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const reportPath = process.argv[2] ? resolve(process.argv[2]) : resolve(dirname(fileURLToPath(import.meta.url)), "compact-index-report.json");
const readSelf = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");

function expectError(code, fn, label) {
  let threw = null;
  try {
    fn();
  } catch (error) {
    threw = error;
  }
  assert.ok(threw, label + " should throw " + code);
  assert.ok(threw instanceof CompactIndexError, label + " should throw CompactIndexError, got " + threw);
  assert.equal(threw.code, code, label + " code: " + threw.message);
  return threw;
}

const NODE_FIELDS_SORTED = [...NODE_FIELDS].sort().join(",");
function assertEveryNodeField(label, original, decoded, source, tokens) {
  assert.equal(Array.isArray(original.nodes), true, label + " original nodes");
  assert.equal(decoded.nodes.length, original.nodes.length, label + " node count");
  assert.equal(Object.keys(decoded).sort().join(","), Object.keys(original).sort().join(","), label + " index keys");
  assert.deepStrictEqual(decoded, original, label + " index deep equal");
  for (let i = 0; i < original.nodes.length; i++) {
    const a = original.nodes[i];
    const b = decoded.nodes[i];
    assert.equal(Object.keys(b).sort().join(","), NODE_FIELDS_SORTED, label + " node " + i + " fields");
    for (const field of NODE_FIELDS) {
      assert.ok(Object.is(b[field], a[field]), label + " node " + i + " field " + field);
    }
    assert.equal(b.id, i, label + " dense id " + i);
    assert.equal(b.tokenStart, b.startToken, label + " tokenStart alias " + i);
    assert.equal(b.tokenEnd, b.endToken, label + " tokenEnd alias " + i);
    assert.equal(b.childOrder, b.order, label + " childOrder alias " + i);
    assert.equal(b.start, tokens[b.startToken].start, label + " source start derivation " + i);
    assert.equal(b.end, tokens[b.endToken - 1].end, label + " source end derivation " + i);
    assert.equal(source.slice(b.start, b.end), source.slice(a.start, a.end), label + " source slice " + i);
  }
}

function roundTrip(label, source, expectedNodes = null, parsedInput = null) {
  const parsed = parsedInput ?? parseSource(source);
  assert.equal(parsed.ok, true, label + " parse accepted");
  assert.equal(parsed.index.valid, true, label + " index valid");
  if (expectedNodes !== null) assert.equal(parsed.index.nodeCount, expectedNodes, label + " expected node count");
  const index = parsed.index;
  const tokens = parsed.tokens;
  const tokensBefore = JSON.stringify(tokens);
  const indexBefore = JSON.stringify(index);
  const encoded = encodeCompactIndex(index, tokens, source);
  assert.ok(encoded instanceof Uint8Array, label + " encoded bytes");
  const meta = inspectCompactIndex(encoded);
  assert.equal(meta.sourceLength, source.length, label + " meta source length");
  assert.equal(meta.tokenCount, tokens.length, label + " meta token count");
  assert.equal(meta.nodeCount, index.nodeCount, label + " meta node count");
  assert.equal(meta.valid, true, label + " meta valid");
  assert.equal(meta.root, ROOT_SENTINEL, label + " meta root sentinel");
  assert.equal(meta.headerBytes, HEADER_BYTES, label + " header bytes");
  assert.equal(meta.metadataBytes + meta.columnBytes, encoded.length, label + " total bytes include metadata");
  assert.equal(meta.columnBytes, index.nodeCount * COLUMN_BYTES_PER_NODE, label + " column bytes per node");
  assert.equal(meta.paddingBytes, (4 - ((HEADER_BYTES + meta.errorMetadataBytes - meta.paddingBytes) % 4)) % 4, label + " padding");
  assert.equal(meta.sourceSha256, sourceIdentity(source).sha256, label + " source identity hash");
  assert.equal(meta.tokensSha256, tokenIdentity(tokens).sha256, label + " token identity hash");
  const decoded = decodeCompactIndex(encoded, { source, tokens });
  assertEveryNodeField(label, index, decoded, source, tokens);
  assert.equal(JSON.stringify(tokens), tokensBefore, label + " encode/decode does not mutate tokens");
  assert.equal(JSON.stringify(index), indexBefore, label + " encode/decode does not mutate index");
  assert.notStrictEqual(decoded, index, label + " decode returns new index");
  assert.notStrictEqual(decoded.nodes, index.nodes, label + " decode returns new nodes");
  if (index.nodeCount <= 1000) {
    const offsets = [0, Math.floor(source.length / 2), source.length];
    for (const offset of offsets) {
      assert.deepStrictEqual(lookup(decoded, source, offset), lookup(index, source, offset), label + " lookup " + offset);
    }
    assert.deepStrictEqual(outline(decoded, source), outline(index, source), label + " outline equality");
  }
  return {
    nodes: index.nodeCount,
    tokenCount: index.tokenCount,
    ordinaryJsonIndexBytes: Buffer.byteLength(JSON.stringify(index), "utf8"),
    compactTotalBytes: encoded.length,
    metadataBytes: meta.metadataBytes,
    columnBytes: meta.columnBytes,
    encoded,
    source,
    tokens,
    index,
  };
}

function listFixtureFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = resolve(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFixtureFiles(full));
    else if (name.endsWith(".simon")) out.push(full);
  }
  return out;
}

// Codec format constants and dictionary.
assert.equal(COMPACT_INDEX_FORMAT, "pi-simon-008b-compact-index-v1");
assert.equal(COMPACT_INDEX_VERSION, 1);
assert.equal(COMPACT_MAGIC, "SICB");
assert.equal(COMPACT_BYTE_ORDER, "little-endian");
assert.equal(COMPACT_BYTE_ORDER_CODE, 1);
assert.equal(KIND_DICTIONARY_VERSION, 1);
assert.equal(HEADER_BYTES, 92);
assert.equal(ROOT_SENTINEL, -1);
assert.equal(NAME_SENTINEL, -1);
assert.equal(KIND_DICTIONARY.length, 49);
assert.equal(new Set(KIND_DICTIONARY).size, KIND_DICTIONARY.length);
assert.equal(KIND_DICTIONARY.join(","), [...KIND_DICTIONARY].sort().join(","), "kind dictionary sorted");
for (let i = 0; i < KIND_DICTIONARY.length; i++) {
  assert.equal(KIND_ID[KIND_DICTIONARY[i]], i);
  assert.equal(kindIdFor(KIND_DICTIONARY[i]), i);
}
assert.deepEqual(COLUMN_ORDER, ["parent", "order", "depth", "startToken", "endToken", "nameStart", "nameEnd", "kindId"]);
assert.equal(COLUMN_BYTES_PER_NODE, 30);
assert.deepEqual(NODE_FIELDS, ["id", "kind", "parent", "order", "childOrder", "depth", "startToken", "endToken", "tokenStart", "tokenEnd", "start", "end", "nameStart", "nameEnd"]);
assert.equal(limits.maxSourceBytes, 90112, "local source limit unchanged");
assert.equal(limits.maxStringLength, 90112, "local string limit unchanged");
assert.equal(limits.maxFuel, 150000000, "local fuel limit unchanged");
assert.equal(DEFAULT_LIMITS.maxSourceBytes, 32768, "reader maxSourceBytes unchanged");
assert.equal(DEFAULT_LIMITS.maxStringLength, 8192, "reader maxStringLength unchanged");
assert.equal(DEFAULT_LIMITS.maxNesting, 32, "reader maxNesting unchanged");
assert.equal(DEFAULT_LIMITS.maxAstNodes, 2000, "reader maxAstNodes unchanged");
assert.equal(compactIndexPolicy.optional, true);
assert.equal(compactIndexPolicy.wiredIntoDefault, false);
assert.equal(compactIndexPolicy.ordinaryJsonDefault, true);

// Self, recorded self fixture, fixtures directory, and all accepted tracked examples.
const selfText = readSelf("parse.simon");
const selfSummary = roundTrip("self", selfText, 30081);
assert.equal(selfSummary.tokenCount, 12795);
assert.ok(selfSummary.compactTotalBytes < selfSummary.ordinaryJsonIndexBytes, "self compact saves bytes");
const recordedSelf = measurementCases().find((item) => item.id === "self");
const recordedSelfSummary = roundTrip("self-recorded-profile-fixture", recordedSelf.source, 30081);
assert.equal(recordedSelfSummary.compactTotalBytes, selfSummary.compactTotalBytes, "self compact bytes stable across CRLF/LF checkout");
const fixtureFiles = listFixtureFiles(fileURLToPath(new URL("./fixtures", import.meta.url)));
assert.ok(fixtureFiles.length >= 5, "fixture files present");
let fixtureNodes = 0;
for (const file of fixtureFiles) {
  const summary = roundTrip("fixture:" + file.slice(root.length + 1), readFileSync(file, "utf8"));
  fixtureNodes += summary.nodes;
}
assert.ok(fixtureNodes > 0, "fixtures contain nodes");

const accepted = acceptedCorpusExamples();
const comparison = JSON.parse(readSelf("comparison.json"));
assert.equal(accepted.length, comparison.counts["both-accept"], "all accepted examples covered");
assert.equal(accepted.length, 89, "accepted example count");
let corpusNodes = 0;
let corpusTokens = 0;
let corpusJsonBytes = 0;
let corpusCompactBytes = 0;
let corpusMetadataBytes = 0;
let corpusColumnBytes = 0;
const seenKinds = new Set();
for (const item of accepted) {
  const parsed = parseSource(item.source);
  assert.equal(parsed.ok, true, item.id + " accepted reparse");
  for (const node of parsed.index.nodes) seenKinds.add(node.kind);
  const summary = roundTrip("accepted-example:" + item.id, item.source, null, item.parsed);
  corpusNodes += summary.nodes;
  corpusTokens += summary.tokenCount;
  corpusJsonBytes += summary.ordinaryJsonIndexBytes;
  corpusCompactBytes += summary.compactTotalBytes;
  corpusMetadataBytes += summary.metadataBytes;
  corpusColumnBytes += summary.columnBytes;
}
for (const kind of seenKinds) assert.ok(Object.prototype.hasOwnProperty.call(KIND_ID, kind), "dictionary covers kind " + kind);
assert.ok(corpusCompactBytes < corpusJsonBytes, "accepted corpus compact saves total bytes");
assert.equal(corpusMetadataBytes + corpusColumnBytes, corpusCompactBytes, "accepted corpus metadata + columns");

// Empty input, rejected empty index, and Unicode source.
const emptyParsed = parseSource("");
assert.equal(emptyParsed.ok, true, "empty parse ok");
assert.equal(emptyParsed.index.valid, true, "empty index valid");
assert.equal(emptyParsed.index.nodeCount, 0, "empty index nodes");
const emptySummary = roundTrip("empty", "", 0);
const emptyMeta = inspectCompactIndex(emptySummary.encoded);
assert.equal(emptyMeta.metadataBytes, HEADER_BYTES, "empty metadata is header");
assert.equal(emptyMeta.columnBytes, 0, "empty columns");
assert.equal(emptySummary.compactTotalBytes, HEADER_BYTES, "empty compact total");
assert.ok(emptySummary.compactTotalBytes > emptySummary.ordinaryJsonIndexBytes, "empty compact larger than JSON");
assert.equal(lookup(decodeCompactIndex(emptySummary.encoded, { source: "", tokens: emptyParsed.tokens }), "", 0).chain.length, 0, "empty decoded lookup");
assert.equal(outline(decodeCompactIndex(emptySummary.encoded, { source: "", tokens: emptyParsed.tokens }), "").length, 0, "empty decoded outline");

const rejectedParsed = parseSource("fn");
assert.equal(rejectedParsed.ok, false, "rejected source parse failed");
assert.equal(rejectedParsed.index.valid, false, "rejected index invalid");
assert.equal(rejectedParsed.index.nodeCount, 0, "rejected index no nodes");
assert.ok(rejectedParsed.index.errors.length > 0, "rejected index error preserved");
const rejectedEncoded = encodeCompactIndex(rejectedParsed.index, rejectedParsed.tokens, "fn");
const rejectedMeta = inspectCompactIndex(rejectedEncoded);
assert.equal(rejectedMeta.valid, false, "rejected meta valid false");
assert.ok(rejectedMeta.errorMetadataBytes > 0, "rejected error metadata bytes");
const rejectedDecoded = decodeCompactIndex(rejectedEncoded, { source: "fn", tokens: rejectedParsed.tokens });
assert.deepStrictEqual(rejectedDecoded, rejectedParsed.index, "rejected empty index roundtrip");

const unicodeSummary = roundTrip("unicode", unicodeFixtureSource);
assert.ok(unicodeFixtureSource.includes("🎵"), "unicode fixture emoji");
assert.ok(unicodeSummary.source.length > [...unicodeSummary.source].length, "unicode fixture has surrogate pairs");
assert.ok(unicodeSummary.nodes > 0, "unicode nodes");
assert.ok(unicodeSummary.compactTotalBytes < unicodeSummary.ordinaryJsonIndexBytes, "unicode compact saves bytes");
const unicodeDecoded = decodeCompactIndex(unicodeSummary.encoded, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens });
for (const node of unicodeDecoded.nodes) {
  assert.equal(unicodeFixtureSource.slice(node.start, node.end), unicodeSummary.source.slice(node.start, node.end), "unicode node source span " + node.id);
  for (const field of ["nameStart", "nameEnd"]) {
    if (node[field] >= 0) assert.ok(node[field] <= unicodeFixtureSource.length, "unicode name offset range " + node.id);
  }
}

// Stale source and stale tokens.
expectError("STALE_SOURCE", () => decodeCompactIndex(unicodeSummary.encoded, { source: unicodeFixtureSource + " ", tokens: unicodeSummary.tokens }), "changed source");
expectError("STALE_SOURCE", () => decodeCompactIndex(unicodeSummary.encoded, { source: unicodeFixtureSource.replace("🎵", "🎶"), tokens: unicodeSummary.tokens }), "same-length changed source");
const mutatedRawTokens = unicodeSummary.tokens.map((token, index) => index === 1 ? { ...token, raw: token.raw + "x" } : { ...token });
expectError("STALE_TOKENS", () => decodeCompactIndex(unicodeSummary.encoded, { source: unicodeFixtureSource, tokens: mutatedRawTokens }), "changed token raw");
const mutatedSpanTokens = unicodeSummary.tokens.map((token, index) => index === 1 ? { ...token, start: token.start + 1 } : { ...token });
expectError("STALE_TOKENS", () => decodeCompactIndex(unicodeSummary.encoded, { source: unicodeFixtureSource, tokens: mutatedSpanTokens }), "changed token span");
expectError("STALE_TOKENS", () => decodeCompactIndex(unicodeSummary.encoded, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens.slice(0, -1) }), "changed token count");
expectError("INVALID_INPUT", () => decodeCompactIndex(null, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "non-buffer input");
expectError("INVALID_INPUT", () => decodeCompactIndex(unicodeSummary.encoded, null), "missing context");
expectError("INVALID_TOKENS", () => decodeCompactIndex(unicodeSummary.encoded, { source: unicodeFixtureSource, tokens: [] }), "empty tokens");

// Malformed headers and lengths.
const buffer = unicodeSummary.encoded;
assert.ok(buffer.length >= HEADER_BYTES);
const headerView = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const copy = (bytes) => Buffer.from(bytes);
expectError("TRUNCATED_HEADER", () => decodeCompactIndex(buffer.subarray(0, 10), { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "truncated header");
let b = copy(buffer); b[HEADER_OFFSETS.magic] ^= 0xff;
expectError("INVALID_MAGIC", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "invalid magic");
b = copy(buffer); headerView(b).setUint16(HEADER_OFFSETS.version, 2, true);
expectError("UNSUPPORTED_VERSION", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "unknown version");
b = copy(buffer); headerView(b).setUint8(HEADER_OFFSETS.byteOrder, 2);
expectError("UNSUPPORTED_BYTE_ORDER", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "unknown byte order");
b = copy(buffer); headerView(b).setUint8(HEADER_OFFSETS.flags, 0x80);
expectError("INVALID_FLAGS", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "invalid flags");
b = copy(buffer); headerView(b).setUint16(HEADER_OFFSETS.kindDictionaryVersion, 2, true);
expectError("UNSUPPORTED_KIND_DICTIONARY", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "unknown dictionary version");
b = copy(buffer); headerView(b).setInt32(HEADER_OFFSETS.root, 0, true);
expectError("INVALID_ROOT", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "invalid root");
b = copy(buffer); headerView(b).setUint32(HEADER_OFFSETS.nodeCount, unicodeSummary.nodes + 1, true);
expectError("TRUNCATED_COLUMNS", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "declared node count too large");
b = copy(buffer); headerView(b).setUint32(HEADER_OFFSETS.nodeCount, 0xffffffff, true);
expectError("TRUNCATED_COLUMNS", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "huge declared node count rejected before allocation");
expectError("TRUNCATED_COLUMNS", () => decodeCompactIndex(buffer.subarray(0, buffer.length - 1), { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "truncated columns");
const trailing = Buffer.concat([copy(buffer), Buffer.from([0])]);
expectError("TRAILING_BYTES", () => decodeCompactIndex(trailing, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "trailing bytes");
b = copy(buffer); headerView(b).setUint32(HEADER_OFFSETS.tokenCount, unicodeSummary.tokens.length + 1, true);
expectError("STALE_TOKENS", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "header token count mismatch");
b = copy(buffer); headerView(b).setUint32(HEADER_OFFSETS.sourceLength, unicodeFixtureSource.length + 1, true);
expectError("STALE_SOURCE", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "header source length mismatch");

// Error metadata: truncation, padding, invalid UTF-8.
expectError("TRUNCATED_METADATA", () => decodeCompactIndex(rejectedEncoded.subarray(0, HEADER_BYTES + 1), { source: "fn", tokens: rejectedParsed.tokens }), "truncated error metadata");
const paddedBase = parseSource("").index;
const paddedIndex = { ...paddedBase, valid: false, errors: ["x"] };
const paddedEncoded = encodeCompactIndex(paddedIndex, emptyParsed.tokens, "");
const paddedMeta = inspectCompactIndex(paddedEncoded);
assert.equal(paddedMeta.paddingBytes, 3, "one-byte error needs three padding bytes");
const paddingStart = paddedMeta.metadataBytes - paddedMeta.paddingBytes;
b = copy(paddedEncoded); b[paddingStart] = 1;
expectError("INVALID_PADDING", () => decodeCompactIndex(b, { source: "", tokens: emptyParsed.tokens }), "nonzero padding");
b = copy(paddedEncoded); b[HEADER_BYTES + 4] = 0xff;
expectError("INVALID_ERRORS", () => decodeCompactIndex(b, { source: "", tokens: emptyParsed.tokens }), "invalid UTF-8 error metadata");
b = copy(paddedEncoded); headerView(b).setUint32(HEADER_BYTES, 0xffffffff, true);
expectError("TRUNCATED_METADATA", () => decodeCompactIndex(b, { source: "", tokens: emptyParsed.tokens }), "error string length too large");
b = copy(paddedEncoded); headerView(b).setUint16(HEADER_OFFSETS.errorCount, 5, true);
expectError("TRUNCATED_METADATA", () => decodeCompactIndex(b, { source: "", tokens: emptyParsed.tokens }), "too many error entries");

// Invalid columns: parent, order, depth, token ranges, names, kind.
const unicodeNodes = unicodeSummary.nodes;
const columnsStart = inspectCompactIndex(buffer).metadataBytes;
const colBase = (index) => {
  let offset = columnsStart;
  for (let i = 0; i < COLUMN_ORDER.length; i++) {
    if (i === index) return offset;
    offset += (COLUMN_ORDER[i] === "kindId" ? 2 : 4) * unicodeNodes;
  }
  throw Error("column index out of range");
};
const parentBase = colBase(0);
const orderBase = colBase(1);
const depthBase = colBase(2);
const startTokenBase = colBase(3);
const endTokenBase = colBase(4);
const nameStartBase = colBase(5);
const nameEndBase = colBase(6);
const kindBase = colBase(7);
const unicodeDecodedForColumns = decodeCompactIndex(buffer, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens });
const namedNodeIndex = unicodeDecodedForColumns.nodes.findIndex((node) => node.nameStart >= 0);
assert.ok(namedNodeIndex >= 0, "unicode fixture has named node");
b = copy(buffer); headerView(b).setInt32(parentBase + 4, 1, true);
expectError("INVALID_PARENT", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "self parent");
b = copy(buffer); headerView(b).setInt32(parentBase + 4, -2, true);
expectError("INVALID_PARENT", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "parent below sentinel");
b = copy(buffer); headerView(b).setInt32(parentBase, 0, true);
expectError("INVALID_PARENT", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "root parent not sentinel");
b = copy(buffer); headerView(b).setUint32(orderBase, 1, true);
expectError("INVALID_ORDER", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "bad root order");
b = copy(buffer); headerView(b).setUint32(depthBase, 1, true);
expectError("INVALID_DEPTH", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "root depth nonzero");
const childIndex = unicodeDecodedForColumns.nodes.findIndex((node) => node.parent !== ROOT_SENTINEL);
assert.ok(childIndex >= 0, "unicode fixture has child");
b = copy(buffer); headerView(b).setUint32(depthBase + childIndex * 4, 99, true);
expectError("INVALID_DEPTH", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "child depth mismatch");
b = copy(buffer); headerView(b).setUint32(startTokenBase, unicodeSummary.tokens.length, true);
expectError("INVALID_TOKEN_RANGE", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "start token out of range");
b = copy(buffer); headerView(b).setUint32(endTokenBase, unicodeSummary.tokens.length, true);
expectError("INVALID_TOKEN_RANGE", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "end token beyond non-EOF range");
b = copy(buffer); headerView(b).setUint32(endTokenBase, 0, true);
expectError("INVALID_TOKEN_RANGE", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "empty token interval");
b = copy(buffer); headerView(b).setInt32(nameStartBase + namedNodeIndex * 4, -1, true);
expectError("INVALID_NAME_RANGE", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "name sentinel mismatch");
b = copy(buffer); headerView(b).setInt32(nameEndBase + namedNodeIndex * 4, unicodeDecodedForColumns.nodes[namedNodeIndex].nameStart, true);
expectError("INVALID_NAME_RANGE", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "name end not greater than start");
b = copy(buffer); headerView(b).setInt32(nameStartBase + namedNodeIndex * 4, unicodeDecodedForColumns.nodes[namedNodeIndex].nameStart + 1, true);
expectError("INVALID_NAME_RANGE", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "name not token aligned");
b = copy(buffer); headerView(b).setUint16(kindBase, KIND_DICTIONARY.length, true);
expectError("INVALID_KIND", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "unknown kind id");
b = copy(buffer); headerView(b).setUint16(kindBase, 0xffff, true);
expectError("INVALID_KIND", () => decodeCompactIndex(b, { source: unicodeFixtureSource, tokens: unicodeSummary.tokens }), "max kind id");

// A previous root can have a parent at the right depth and the next available order.
const twoSource = "fn f()->num {1}\nfn g()->num {2}";
const two = parseSource(twoSource);
const twoContext = { source: twoSource, tokens: two.tokens };
const moved = structuredClone(two.index);
const tail = moved.nodes.at(-1);
const earlier = moved.nodes.find((n) => n.depth === tail.depth);
tail.parent = earlier.parent;
tail.order = tail.childOrder = 1;
expectError("INVALID_PARENT", () => encodeCompactIndex(moved, two.tokens, twoSource), "closed parent on encode");
const shifted = encodeCompactIndex(two.index, two.tokens, twoSource);
shifted.writeInt32LE(tail.parent, HEADER_BYTES + tail.id * 4);
shifted.writeUInt32LE(1, HEADER_BYTES + (moved.nodeCount + tail.id) * 4);
expectError("INVALID_PARENT", () => decodeCompactIndex(shifted, twoContext), "closed parent on decode");
expectError("STALE_TOKENS", () => encodeCompactIndex(two.index, two.tokens, twoSource.replace("f()", "h()")), "stale spellings on encode");
const bomError = { ...paddedIndex, errors: ["\ufeffmessage"] };
assert.deepEqual(decodeCompactIndex(encodeCompactIndex(bomError, emptyParsed.tokens, ""), { source: "", tokens: emptyParsed.tokens }), bomError);
expectError("INVALID_ERRORS", () => encodeCompactIndex({ ...paddedIndex, errors: ["\ud800"] }, emptyParsed.tokens, ""), "lossy UTF-8");

// Encoder rejects invalid index/tokens/ranges before writing a buffer.
const small = roundTrip("encoder-validation", readFileSync(fixtureFiles[0], "utf8"));
const smallIndex = small.index;
const smallTokens = small.tokens;
const smallNamedIndex = smallIndex.nodes.findIndex((node) => node.nameStart >= 0);
assert.ok(smallNamedIndex >= 0, "small fixture has a named node");
const cloneIndex = (mutate) => {
  const cloned = {
    ...smallIndex,
    nodes: smallIndex.nodes.map((node) => ({ ...node })),
    errors: [...smallIndex.errors],
  };
  mutate(cloned);
  return cloned;
};
expectError("INVALID_INDEX_METADATA", () => encodeCompactIndex(null, smallTokens, small.source), "null index");
expectError("INVALID_ROOT", () => encodeCompactIndex(cloneIndex((idx) => { idx.root = 0; }), smallTokens, small.source), "encode invalid root");
expectError("INVALID_INDEX_METADATA", () => encodeCompactIndex(cloneIndex((idx) => { idx.nodeCount += 1; }), smallTokens, small.source), "encode bad node count");
expectError("INVALID_TOKENS", () => encodeCompactIndex(cloneIndex((idx) => { idx.tokenCount += 1; }), smallTokens, small.source), "encode bad token count");
expectError("INVALID_NODE_FIELDS", () => encodeCompactIndex(cloneIndex((idx) => { idx.nodes[0].extra = 1; }), smallTokens, small.source), "encode extra node field");
expectError("INVALID_NODE_ALIAS", () => encodeCompactIndex(cloneIndex((idx) => { idx.nodes[0].id = 1; }), smallTokens, small.source), "encode bad dense id");
expectError("INVALID_NODE_ALIAS", () => encodeCompactIndex(cloneIndex((idx) => { idx.nodes[0].tokenStart += 1; }), smallTokens, small.source), "encode bad token alias");
expectError("INVALID_NODE_ALIAS", () => encodeCompactIndex(cloneIndex((idx) => { idx.nodes[0].childOrder += 1; }), smallTokens, small.source), "encode bad order alias");
expectError("INVALID_PARENT", () => encodeCompactIndex(cloneIndex((idx) => { idx.nodes[0].parent = 0; }), smallTokens, small.source), "encode invalid parent");
expectError("INVALID_ORDER", () => encodeCompactIndex(cloneIndex((idx) => { idx.nodes[0].order = 1; }), smallTokens, small.source), "encode invalid order");
expectError("INVALID_DEPTH", () => encodeCompactIndex(cloneIndex((idx) => { idx.nodes[0].depth = 1; }), smallTokens, small.source), "encode invalid depth");
expectError("INVALID_TOKEN_RANGE", () => encodeCompactIndex(cloneIndex((idx) => { idx.nodes[0].startToken = smallTokens.length; }), smallTokens, small.source), "encode invalid token range");
expectError("INVALID_SOURCE_BOUNDS", () => encodeCompactIndex(cloneIndex((idx) => { idx.nodes[0].start += 1; }), smallTokens, small.source), "encode stale source bounds");
expectError("INVALID_NAME_RANGE", () => encodeCompactIndex(cloneIndex((idx) => { idx.nodes[smallNamedIndex].nameStart = -1; }), smallTokens, small.source), "encode bad name sentinel");
expectError("UNKNOWN_KIND", () => encodeCompactIndex(cloneIndex((idx) => { idx.nodes[0].kind = "NoSuchKind"; }), smallTokens, small.source), "encode unknown kind");
expectError("INVALID_ERRORS", () => encodeCompactIndex(cloneIndex((idx) => { idx.errors = [1]; }), smallTokens, small.source), "encode non-string error");
expectError("INVALID_TOKENS", () => encodeCompactIndex(smallIndex, smallTokens.slice(0, -1), small.source), "encode stale token count");
expectError("INVALID_TOKENS", () => encodeCompactIndex(smallIndex, [], small.source), "encode empty tokens");

// Quick driver smoke (no memory child/aggregate) and report validation.
const quick = runCompactIndexMeasure({
  runs: 1,
  warmups: 1,
  measureMemory: false,
  measureAggregate: false,
  cases: ["unicode", "empty"],
});
assert.equal(quick.cases.length, 2, "quick measure cases");
const quickUnicode = quick.cases.find((item) => item.id === "unicode");
assert.equal(quickUnicode.storage.compactTotalBytes, unicodeSummary.compactTotalBytes, "quick unicode compact bytes");
assert.equal(quickUnicode.encode.samplesMs.length, 1, "quick encode sample");
assert.equal(quickUnicode.decode.samplesMs.length, 1, "quick decode sample");
assert.equal(quickUnicode.lookup.matches, true, "quick lookup matches");
assert.equal(quickUnicode.lookup.outlineMatches, true, "quick outline matches");
const quickEmpty = quick.cases.find((item) => item.id === "empty");
assert.equal(quickEmpty.storage.shouldUseCompact, false, "quick empty optional threshold");
assert.equal(quickQuickAdversarial(quick), false, "quick adversarial empty savings negative");
function quickQuickAdversarial(result) {
  return result.adversarialCase ? result.adversarialCase.shouldUseCompact : false;
}
const memoryChild = spawnSync(process.execPath, ["--expose-gc", fileURLToPath(new URL("./compact-index-measure.mjs", import.meta.url)), "--memory-case", "empty"], {
  encoding: "utf8",
  timeout: 120000,
});
assert.equal(memoryChild.status, 0, "memory probe child exit: " + (memoryChild.stderr || ""));
const memoryProbeJson = JSON.parse(String(memoryChild.stdout).trim().split(/\r?\n/).filter(Boolean).pop());
assert.equal(memoryProbeJson.caseId, "empty", "memory probe case");
assert.ok(memoryProbeJson.maxRSSKiB > 0 && Number.isInteger(memoryProbeJson.encodedBufferBytes), "memory probe metrics");

const report = JSON.parse(readFileSync(reportPath, "utf8"));
assert.equal(report.format, compactReportFormat, "report format");
assert.equal(report.acceptedBase, acceptedBase, "report accepted base");
assert.equal(report.node, process.version, "report node");
assert.equal(report.runtime.node, report.node, "report runtime node");
assert.ok(report.runtime.platform && report.runtime.architecture && report.runtime.cpuModel && report.runtime.cpuCount > 0, "report runtime hardware");
assert.equal(report.config.runsPerCase, 5, "report runs per case");
assert.equal(report.config.warmupsPerCase, 1, "report warmups");
assert.equal(report.config.measuredMemory, true, "report measured memory");
assert.equal(report.config.measuredAggregate, true, "report measured aggregate");
assert.ok(report.methods.timing && report.methods.storageBaseline && report.methods.memory && report.methods.lookup, "report methods");
assert.equal(report.codec.format, COMPACT_INDEX_FORMAT, "report codec format");
assert.equal(report.codec.version, COMPACT_INDEX_VERSION, "report codec version");
assert.equal(report.codec.magic, COMPACT_MAGIC, "report codec magic");
assert.equal(report.codec.byteOrder, COMPACT_BYTE_ORDER, "report codec byte order");
assert.equal(report.codec.kindDictionaryVersion, KIND_DICTIONARY_VERSION, "report dictionary version");
assert.equal(report.codec.kindDictionary.length, KIND_DICTIONARY.length, "report dictionary length");
assert.equal(report.codec.columnBytesPerNode, COLUMN_BYTES_PER_NODE, "report column bytes per node");
assert.deepEqual(report.codec.columnOrder, COLUMN_ORDER, "report column order");
assert.equal(report.codec.headerBytes, HEADER_BYTES, "report header bytes");
assert.equal(report.codec.rootSentinel, ROOT_SENTINEL, "report root sentinel");
assert.equal(report.codec.nameSentinel, NAME_SENTINEL, "report name sentinel");
assert.equal(report.codec.policy.optional, true, "report optional policy");
assert.equal(report.codec.policy.wiredIntoDefault, false, "report optional not wired");
const expectedCaseIds = ["self", "score", "branches", "equal-token-shallow", "equal-token-deep", "unicode", "empty"];
assert.deepEqual(report.cases.map((item) => item.id), expectedCaseIds, "report cases");
for (const row of report.cases) {
  assert.ok(row.sourceIdentity.sha256.length === 64 && row.tokenIdentity.sha256.length === 64, row.id + " identity hashes");
  assert.equal(row.encode.runs, 5, row.id + " encode runs");
  assert.equal(row.encode.samplesMs.length, 5, row.id + " encode samples");
  assert.equal(row.decode.runs, 5, row.id + " decode runs");
  assert.equal(row.decode.samplesMs.length, 5, row.id + " decode samples");
  assert.ok(Math.abs(row.encode.medianMs - medianOf(row.encode.samplesMs)) < 0.01, row.id + " encode median");
  assert.ok(Math.abs(row.decode.medianMs - medianOf(row.decode.samplesMs)) < 0.01, row.id + " decode median");
  assert.equal(row.storage.compactTotalBytes, row.storage.metadataBytes + row.storage.columnBytes, row.id + " compact total includes metadata");
  assert.equal(row.storage.columnBytes, row.nodeCount * COLUMN_BYTES_PER_NODE, row.id + " column bytes");
  assert.equal(row.storage.savingsBytes, row.storage.ordinaryJsonIndexBytes - row.storage.compactTotalBytes, row.id + " savings bytes");
  assert.equal(row.storage.shouldUseCompact, row.storage.compactTotalBytes < row.storage.ordinaryJsonIndexBytes, row.id + " optional threshold");
  assert.ok(row.storage.ordinaryJsonIndexBytes > 0 && row.storage.compactTotalBytes >= HEADER_BYTES, row.id + " storage positive");
  assert.ok(row.lookup.matches === true && row.lookup.outlineMatches === true, row.id + " lookup/outline matches");
  assert.equal(row.lookup.offsetCount, row.lookup.probeOffsets.length, row.id + " probe offsets");
  assert.equal(row.lookup.original.samplesMs.length, 5, row.id + " lookup samples");
  assert.equal(row.lookup.decoded.samplesMs.length, 5, row.id + " decoded lookup samples");
  assert.ok(row.memory && row.memory.caseId === row.id && row.memory.maxRSSKiB > 0 && row.memory.gcAvailable === true, row.id + " memory probe");
  assert.ok(Number.isInteger(row.memory.encodedBufferBytes), row.id + " memory encoded buffer bytes");
}
const reportSelf = report.cases.find((item) => item.id === "self");
assert.equal(reportSelf.nodeCount, 30081, "report self nodes");
assert.equal(reportSelf.tokenCount, 12795, "report self tokens");
assert.equal(reportSelf.storage.shouldUseCompact, true, "report self savings");
assert.ok(reportSelf.storage.compactTotalBytes < reportSelf.storage.ordinaryJsonIndexBytes, "report self compact smaller");
const reportEmpty = report.cases.find((item) => item.id === "empty");
assert.equal(reportEmpty.nodeCount, 0, "report empty nodes");
assert.equal(reportEmpty.storage.shouldUseCompact, false, "report empty compact larger");
assert.ok(reportEmpty.storage.savingsBytes < 0, "report empty negative savings");
const reportUnicode = report.cases.find((item) => item.id === "unicode");
assert.equal(reportUnicode.nodeCount, unicodeSummary.nodes, "report unicode nodes");
assert.ok(reportUnicode.storage.shouldUseCompact, "report unicode savings");

assert.ok(report.aggregate, "report aggregate present");
assert.equal(report.aggregate.acceptedExamples, accepted.length, "report aggregate accepted count");
assert.deepEqual(report.aggregate.fileIds, accepted.map((item) => item.id), "report aggregate files match");
assert.equal(report.aggregate.nodeCount, corpusNodes, "report aggregate nodes");
assert.equal(report.aggregate.tokenCount, corpusTokens, "report aggregate tokens");
assert.equal(report.aggregate.storage.compactTotalBytes, corpusCompactBytes, "report aggregate compact bytes");
assert.equal(report.aggregate.storage.ordinaryJsonIndexBytes, corpusJsonBytes, "report aggregate JSON bytes");
assert.equal(report.aggregate.storage.metadataBytes, corpusMetadataBytes, "report aggregate metadata bytes");
assert.equal(report.aggregate.storage.columnBytes, corpusColumnBytes, "report aggregate column bytes");
assert.equal(report.aggregate.storage.metadataBytes + report.aggregate.storage.columnBytes, report.aggregate.storage.compactTotalBytes, "report aggregate total math");
assert.equal(report.aggregate.storage.shouldUseCompact, true, "report aggregate savings");
assert.equal(report.aggregate.encode.samplesMs.length, 5, "report aggregate encode samples");
assert.equal(report.aggregate.decode.samplesMs.length, 5, "report aggregate decode samples");

assert.ok(report.adversarialCase && report.adversarialCase.id === "empty", "report adversarial case");
assert.equal(report.adversarialCase.shouldUseCompact, false, "report adversarial optional threshold");
assert.equal(report.adversarialCase.compactTotalBytes, 92, "report adversarial compact total");
assert.equal(report.decision.optional, true, "report decision optional");
assert.equal(report.decision.wiredIntoDefault, false, "report decision not wired");
assert.equal(report.decision.emptyInputShowsOverhead, true, "report decision empty overhead");
assert.ok(Array.isArray(report.limitations) && report.limitations.length >= 5, "report limitations recorded");
assert.ok(report.limitations.some((line) => line.includes("optional") || line.includes("default")), "report optional/default limitation");

function medianOf(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

console.log(JSON.stringify({
  format: "pi-simon-008b-compact-check-v1",
  acceptedBase,
  self: { nodes: selfSummary.nodes, tokens: selfSummary.tokenCount, jsonBytes: selfSummary.ordinaryJsonIndexBytes, compactBytes: selfSummary.compactTotalBytes },
  acceptedExamples: accepted.length,
  fixtures: fixtureFiles.length,
  fixtureNodes,
  acceptedCorpusNodes: corpusNodes,
  acceptedCorpusJsonBytes: corpusJsonBytes,
  acceptedCorpusCompactBytes: corpusCompactBytes,
  unicodeNodes: unicodeSummary.nodes,
  emptyCompactBytes: emptySummary.compactTotalBytes,
  emptyJsonBytes: emptySummary.ordinaryJsonIndexBytes,
  reportCases: report.cases.length,
  memoryProbeKiB: memoryProbeJson.maxRSSKiB,
}));
