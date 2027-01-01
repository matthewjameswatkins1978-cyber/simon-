// Optional offline compact index codec for PI-SIMON-008B.
// Ordinary JSON indexes remain the default; this module is not imported by the
// production driver, parser, resolver or index builder.
import { createHash } from "node:crypto";
import { TextDecoder } from "node:util";

export const COMPACT_INDEX_FORMAT = "pi-simon-008b-compact-index-v1";
export const COMPACT_MAGIC = "SICB";
export const COMPACT_MAGIC_BYTES = Object.freeze([0x53, 0x49, 0x43, 0x42]);
export const COMPACT_INDEX_VERSION = 1;
export const COMPACT_BYTE_ORDER = "little-endian";
export const COMPACT_BYTE_ORDER_CODE = 1;
export const KIND_DICTIONARY_VERSION = 1;
export const ROOT_SENTINEL = -1;
export const NAME_SENTINEL = -1;

export const KIND_DICTIONARY = Object.freeze([
  "Alias", "And", "Arm", "Atom", "Binding", "Block", "Compare", "Constructor",
  "Equality", "Export", "Expr", "Field", "Function", "Handler", "IdentifierPattern",
  "If", "Import", "ImportAlias", "ImportId", "ImportItem", "ImportItems", "ItemAlias",
  "LiteralPattern", "Match", "Member", "Module", "ModuleName", "NamedArg", "Or",
  "Parameter", "ParenCall", "PatternField", "Pin", "PipeRhs", "PositionalArg",
  "Product", "QualifiedCall", "QualifiedType", "Range", "Record", "RecordPattern",
  "SimpleCall", "Sum", "Unary", "Variant", "VariantConstruction", "VariantPattern",
  "Version", "WildcardPattern",
].sort());
export const KIND_ID = Object.freeze(Object.fromEntries(KIND_DICTIONARY.map((kind, id) => [kind, id])));

export const HEADER_OFFSETS = Object.freeze({
  magic: 0,
  version: 4,
  byteOrder: 6,
  flags: 7,
  kindDictionaryVersion: 8,
  errorCount: 10,
  root: 12,
  nodeCount: 16,
  tokenCount: 20,
  sourceLength: 24,
  sourceSha256: 28,
  tokensSha256: 60,
  end: 92,
});
export const HEADER_BYTES = HEADER_OFFSETS.end;
export const ERROR_LENGTH_BYTES = 4;
export const ERROR_COUNT_MAX = 0xffff;
export const COLUMN_ORDER = Object.freeze([
  "parent", "order", "depth", "startToken", "endToken", "nameStart", "nameEnd", "kindId",
]);
export const COLUMN_SPECS = Object.freeze({
  parent: Object.freeze({ type: "int32", bytes: 4, signed: true, sentinel: ROOT_SENTINEL }),
  order: Object.freeze({ type: "uint32", bytes: 4, signed: false }),
  depth: Object.freeze({ type: "uint32", bytes: 4, signed: false }),
  startToken: Object.freeze({ type: "uint32", bytes: 4, signed: false }),
  endToken: Object.freeze({ type: "uint32", bytes: 4, signed: false }),
  nameStart: Object.freeze({ type: "int32", bytes: 4, signed: true, sentinel: NAME_SENTINEL }),
  nameEnd: Object.freeze({ type: "int32", bytes: 4, signed: true, sentinel: NAME_SENTINEL }),
  kindId: Object.freeze({ type: "uint16", bytes: 2, signed: false }),
});
export const COLUMN_BYTES_PER_NODE = COLUMN_ORDER.reduce((sum, key) => sum + COLUMN_SPECS[key].bytes, 0);
export const NODE_FIELDS = Object.freeze([
  "id", "kind", "parent", "order", "childOrder", "depth", "startToken", "endToken",
  "tokenStart", "tokenEnd", "start", "end", "nameStart", "nameEnd",
]);
export const UINT32_MAX = 0xffffffff;
export const INT32_MAX = 0x7fffffff;
export const INT32_MIN = -0x80000000;

export class CompactIndexError extends Error {
  constructor(code, message, detail = null) {
    super(code + ": " + message);
    this.name = "CompactIndexError";
    this.code = code;
    this.detail = detail;
  }
}

function fail(code, message, detail = null) {
  throw new CompactIndexError(code, message, detail);
}

function ensure(condition, code, message, detail = null) {
  if (!condition) fail(code, message, detail);
}

function isNonNegativeSafeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isUnsigned32(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= UINT32_MAX;
}

function isSigned32(value) {
  return Number.isSafeInteger(value) && value >= INT32_MIN && value <= INT32_MAX;
}

function checkSource(source) {
  ensure(typeof source === "string", "INVALID_INPUT", "source must be a string");
  ensure(source.length <= UINT32_MAX, "LENGTH_MISMATCH", "source exceeds uint32 UTF-16 length");
}

function checkTokens(tokens, source) {
  ensure(Array.isArray(tokens), "INVALID_TOKENS", "tokens must be an array");
  ensure(tokens.length > 0, "INVALID_TOKENS", "token table must contain at least the EOF token");
  ensure(tokens.length <= UINT32_MAX, "LENGTH_MISMATCH", "token count exceeds uint32");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    ensure(token && typeof token === "object", "INVALID_TOKENS", "token " + i + " must be an object");
    ensure(typeof token.kind === "string" && typeof token.raw === "string" && typeof token.value === "string",
      "INVALID_TOKENS", "token " + i + " kind/raw/value must be strings");
    ensure(isNonNegativeSafeInteger(token.start) && isNonNegativeSafeInteger(token.end) && token.start <= token.end,
      "INVALID_TOKENS", "token " + i + " has invalid source interval");
    ensure(token.start <= source.length && token.end <= source.length,
      "INVALID_TOKENS", "token " + i + " source interval exceeds source");
    ensure(isNonNegativeSafeInteger(token.line) && token.line >= 1,
      "INVALID_TOKENS", "token " + i + " line must be a positive integer");
    if (token.reason !== undefined) {
      ensure(typeof token.reason === "string", "INVALID_TOKENS", "token " + i + " reason must be text");
    }
    if (token.errorStart !== undefined) {
      ensure(isNonNegativeSafeInteger(token.errorStart) && token.errorStart <= source.length,
        "INVALID_TOKENS", "token " + i + " errorStart invalid");
    }
    if (token.errorEnd !== undefined) {
      ensure(isNonNegativeSafeInteger(token.errorEnd) && token.errorEnd <= source.length,
        "INVALID_TOKENS", "token " + i + " errorEnd invalid");
    }
  }
}

export function sourceIdentitySha256(source) {
  checkSource(source);
  return createHash("sha256").update(Buffer.from(source, "utf16le")).digest();
}

export function tokenIdentitySha256(tokens) {
  ensure(Array.isArray(tokens), "INVALID_TOKENS", "tokens must be an array for identity");
  const hash = createHash("sha256");
  hash.update("pi-simon-008b-token-table-v1\n");
  hash.update(String(tokens.length));
  hash.update("\n");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    ensure(token && typeof token === "object", "INVALID_TOKENS", "token " + i + " missing for identity");
    hash.update(JSON.stringify([
      token.kind,
      token.raw,
      token.value,
      token.start,
      token.end,
      token.line,
      token.reason ?? "",
      token.errorStart ?? token.start,
      token.errorEnd ?? token.end,
    ]));
    hash.update("\n");
  }
  return hash.digest();
}

export function sourceIdentity(source) {
  const digest = sourceIdentitySha256(source);
  return Object.freeze({ length: source.length, encoding: "utf16le", sha256: digest.toString("hex") });
}

export function tokenIdentity(tokens) {
  const digest = tokenIdentitySha256(tokens);
  return Object.freeze({ count: tokens.length, encoding: "canonical-json-v1", sha256: digest.toString("hex") });
}

export function kindIdFor(name) {
  ensure(typeof name === "string" && Object.prototype.hasOwnProperty.call(KIND_ID, name),
    "UNKNOWN_KIND", "Unknown index node kind '" + String(name) + "'");
  return KIND_ID[name];
}

export function kindNameFor(id) {
  ensure(Number.isInteger(id) && id >= 0 && id < KIND_DICTIONARY.length,
    "INVALID_KIND", "Kind id " + String(id) + " is outside the dictionary");
  return KIND_DICTIONARY[id];
}

function errorMetadataSize(errors) {
  ensure(Array.isArray(errors), "INVALID_ERRORS", "errors must be an array");
  ensure(errors.length <= ERROR_COUNT_MAX, "INVALID_ERRORS", "error count exceeds uint16");
  let bytes = 0;
  for (let i = 0; i < errors.length; i++) {
    const text = errors[i];
    ensure(typeof text === "string", "INVALID_ERRORS", "error " + i + " must be text");
    ensure(text.isWellFormed(), "INVALID_ERRORS", "Unpaired surrogate in error metadata");
    const length = Buffer.byteLength(text, "utf8");
    ensure(length <= UINT32_MAX, "INVALID_ERRORS", "error " + i + " exceeds uint32 byte length");
    bytes += ERROR_LENGTH_BYTES + length;
    ensure(Number.isSafeInteger(bytes), "LENGTH_MISMATCH", "error metadata length overflow");
  }
  return bytes;
}

function paddingFor(rawOffset) {
  return (4 - (rawOffset % 4)) % 4;
}

function columnOffsets(nodeCount, columnsStart) {
  let cursor = columnsStart;
  const offsets = {};
  for (const key of COLUMN_ORDER) {
    offsets[key] = cursor;
    cursor += COLUMN_SPECS[key].bytes * nodeCount;
  }
  return { offsets, end: cursor };
}

// Digest equality cannot establish that the caller paired the right input and tokens.
function checkSpellings(tokens, source) {
  let end = 0;
  for (const t of tokens) {
    ensure(t.start >= end && source.slice(t.start, t.end) === t.raw,
      "STALE_TOKENS", "Token spelling or position disagrees with the source");
    end = t.end;
  }
  ensure(tokens.at(-1).kind === "eof" && tokens.at(-1).start === source.length,
    "INVALID_TOKENS", "Missing final EOF at source end");
}

// Only the current preorder path can supply a parent.
function checkPath(path, id, parent, depth, start, end) {
  ensure(depth <= path.length, "INVALID_PARENT", "Missing ancestor at node " + id);
  const owner = depth ? path[depth - 1] : null;
  ensure((owner?.id ?? ROOT_SENTINEL) === parent, "INVALID_PARENT", "Closed parent at node " + id);
  ensure(!owner || (owner.start <= start && end <= owner.end),
    "INVALID_TOKEN_RANGE", "Child exceeds parent at node " + id);
  ensure(!path[depth] || path[depth].end <= start,
    "INVALID_TOKEN_RANGE", "Overlapping siblings at node " + id);
  path.length = depth;
  path.push({ id, start, end });
}

function tokenSpanKeys(tokens) {
  const spans = new Set();
  for (const token of tokens) spans.add(token.start + ":" + token.end);
  return spans;
}

function validateIndexMetadata(index, tokens, source) {
  ensure(index && typeof index === "object", "INVALID_INDEX_METADATA", "index must be an object");
  ensure(typeof index.valid === "boolean", "INVALID_INDEX_METADATA", "index.valid must be boolean");
  ensure(Array.isArray(index.errors), "INVALID_ERRORS", "index.errors must be an array");
  ensure(index.root === ROOT_SENTINEL, "INVALID_ROOT", "index.root must be signed sentinel -1");
  ensure(Array.isArray(index.nodes), "INVALID_INDEX_METADATA", "index.nodes must be an array");
  ensure(isUnsigned32(index.nodeCount) && index.nodeCount === index.nodes.length,
    "INVALID_INDEX_METADATA", "index.nodeCount must equal nodes.length");
  ensure(isUnsigned32(index.tokenCount) && index.tokenCount === tokens.length,
    "INVALID_TOKENS", "token table length must equal index.tokenCount");
  errorMetadataSize(index.errors);
  checkTokens(tokens, source);
  checkSource(source);
}

function validateNodesForEncode(index, tokens, source) {
  const nodes = index.nodes;
  const tokenCount = tokens.length;
  const spanKeys = tokenSpanKeys(tokens);
  const seenOrder = new Map();
  const path = [];
  const expectedKeys = NODE_FIELDS.join(",");
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    ensure(node && typeof node === "object" && !Array.isArray(node),
      "INVALID_INDEX_METADATA", "node " + i + " must be an object");
    ensure(Object.keys(node).sort().join(",") === expectedKeys.slice().split(",").sort().join(","),
      "INVALID_NODE_FIELDS", "node " + i + " must expose exactly the index node fields");
    ensure(node.id === i, "INVALID_NODE_ALIAS", "node " + i + " id must equal dense index " + i);
    ensure(typeof node.kind === "string", "UNKNOWN_KIND", "node " + i + " kind must be text");
    kindIdFor(node.kind);
    ensure(Number.isInteger(node.parent) && node.parent >= ROOT_SENTINEL && node.parent < i,
      "INVALID_PARENT", "node " + i + " parent must be -1 or precede the node");
    ensure(isSigned32(node.parent), "INVALID_PARENT", "node " + i + " parent outside int32");
    ensure(isUnsigned32(node.order), "INVALID_ORDER", "node " + i + " order outside uint32");
    const seen = seenOrder.get(node.parent) ?? 0;
    ensure(node.order === seen, "INVALID_ORDER", "node " + i + " sibling order must be " + seen);
    seenOrder.set(node.parent, seen + 1);
    ensure(node.childOrder === node.order, "INVALID_NODE_ALIAS", "node " + i + " childOrder alias mismatch");
    ensure(isUnsigned32(node.depth), "INVALID_DEPTH", "node " + i + " depth outside uint32");
    if (node.parent === ROOT_SENTINEL) {
      ensure(node.depth === 0, "INVALID_DEPTH", "root node " + i + " must have depth 0");
    } else {
      ensure(node.depth === nodes[node.parent].depth + 1, "INVALID_DEPTH", "node " + i + " depth must follow parent");
    }
    ensure(Number.isInteger(node.startToken) && node.startToken >= 0 && node.startToken < tokenCount,
      "INVALID_TOKEN_RANGE", "node " + i + " startToken outside token table");
    ensure(Number.isInteger(node.endToken) && node.endToken > node.startToken && node.endToken <= tokenCount - 1,
      "INVALID_TOKEN_RANGE", "node " + i + " endToken outside non-EOF token range");
    ensure(node.tokenStart === node.startToken && node.tokenEnd === node.endToken,
      "INVALID_NODE_ALIAS", "node " + i + " token aliases mismatch");
    checkPath(path, i, node.parent, node.depth, node.startToken, node.endToken);
    const start = tokens[node.startToken].start;
    const end = tokens[node.endToken - 1].end;
    ensure(node.start === start && node.end === end,
      "INVALID_SOURCE_BOUNDS", "node " + i + " source bounds do not match token table");
    ensure(end >= start && end <= source.length, "INVALID_SOURCE_BOUNDS", "node " + i + " source bounds invalid");
    ensure(Number.isInteger(node.nameStart) && Number.isInteger(node.nameEnd),
      "INVALID_NAME_RANGE", "node " + i + " name offsets must be integers");
    ensure(isSigned32(node.nameStart) && isSigned32(node.nameEnd),
      "INVALID_NAME_RANGE", "node " + i + " name offsets outside int32");
    const unnamed = node.nameStart === NAME_SENTINEL && node.nameEnd === NAME_SENTINEL;
    ensure(unnamed || (node.nameStart >= 0 && node.nameEnd > node.nameStart),
      "INVALID_NAME_RANGE", "node " + i + " name sentinel/ranges invalid");
    if (!unnamed) {
      ensure(node.nameStart >= start && node.nameEnd <= end && node.nameEnd <= source.length,
        "INVALID_NAME_RANGE", "node " + i + " name span outside node/source bounds");
      ensure(spanKeys.has(node.nameStart + ":" + node.nameEnd),
        "INVALID_NAME_RANGE", "node " + i + " name span must align to a token boundary");
    }
  }
}

function parseHeader(buffer) {
  ensure(buffer.length >= HEADER_BYTES, "TRUNCATED_HEADER", "compact index header is truncated");
  for (let i = 0; i < COMPACT_MAGIC_BYTES.length; i++) {
    ensure(buffer[i] === COMPACT_MAGIC_BYTES[i], "INVALID_MAGIC", "compact index magic mismatch");
  }
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const version = view.getUint16(HEADER_OFFSETS.version, true);
  ensure(version === COMPACT_INDEX_VERSION, "UNSUPPORTED_VERSION", "Unsupported compact index version " + version, version);
  const byteOrder = view.getUint8(HEADER_OFFSETS.byteOrder);
  ensure(byteOrder === COMPACT_BYTE_ORDER_CODE, "UNSUPPORTED_BYTE_ORDER", "Unsupported byte order code " + byteOrder, byteOrder);
  const flags = view.getUint8(HEADER_OFFSETS.flags);
  ensure((flags & ~1) === 0, "INVALID_FLAGS", "Reserved flag bits must be zero", flags);
  const kindDictionaryVersion = view.getUint16(HEADER_OFFSETS.kindDictionaryVersion, true);
  ensure(kindDictionaryVersion === KIND_DICTIONARY_VERSION, "UNSUPPORTED_KIND_DICTIONARY",
    "Unsupported kind dictionary version " + kindDictionaryVersion, kindDictionaryVersion);
  const errorCount = view.getUint16(HEADER_OFFSETS.errorCount, true);
  const root = view.getInt32(HEADER_OFFSETS.root, true);
  ensure(root === ROOT_SENTINEL, "INVALID_ROOT", "root must be signed sentinel -1", root);
  const nodeCount = view.getUint32(HEADER_OFFSETS.nodeCount, true);
  const tokenCount = view.getUint32(HEADER_OFFSETS.tokenCount, true);
  const sourceLength = view.getUint32(HEADER_OFFSETS.sourceLength, true);
  const sourceSha = buffer.subarray(HEADER_OFFSETS.sourceSha256, HEADER_OFFSETS.sourceSha256 + 32);
  const tokensSha = buffer.subarray(HEADER_OFFSETS.tokensSha256, HEADER_OFFSETS.tokensSha256 + 32);
  let cursor = HEADER_BYTES;
  for (let i = 0; i < errorCount; i++) {
    ensure(cursor + ERROR_LENGTH_BYTES <= buffer.length, "TRUNCATED_METADATA", "error length metadata is truncated");
    const length = view.getUint32(cursor, true);
    cursor += ERROR_LENGTH_BYTES;
    ensure(length <= buffer.length - cursor, "TRUNCATED_METADATA", "error string metadata is truncated");
    cursor += length;
  }
  const errorEnd = cursor;
  const padding = paddingFor(errorEnd);
  ensure(errorEnd + padding <= buffer.length, "TRUNCATED_METADATA", "error metadata padding is truncated");
  for (let i = 0; i < padding; i++) {
    ensure(buffer[errorEnd + i] === 0, "INVALID_PADDING", "error metadata padding must be zero");
  }
  const columnsStart = errorEnd + padding;
  const columnsBytes = nodeCount * COLUMN_BYTES_PER_NODE;
  ensure(Number.isSafeInteger(columnsBytes), "LENGTH_MISMATCH", "column byte length overflow");
  const expectedTotal = columnsStart + columnsBytes;
  ensure(Number.isSafeInteger(expectedTotal), "LENGTH_MISMATCH", "compact length overflow");
  if (buffer.length < expectedTotal) {
    fail("TRUNCATED_COLUMNS", "compact columns are truncated", { expectedTotal, actual: buffer.length });
  }
  if (buffer.length > expectedTotal) {
    fail("TRAILING_BYTES", "compact index has trailing bytes", { expectedTotal, actual: buffer.length });
  }
  return {
    version,
    byteOrder,
    flags,
    valid: (flags & 1) === 1,
    kindDictionaryVersion,
    errorCount,
    root,
    nodeCount,
    tokenCount,
    sourceLength,
    sourceSha,
    tokensSha,
    errorEnd,
    padding,
    columnsStart,
    columnsBytes,
    totalBytes: buffer.length,
  };
}

export function inspectCompactIndex(input) {
  ensure(input instanceof Uint8Array, "INVALID_INPUT", "compact index must be a byte array");
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const header = parseHeader(buffer);
  return {
    format: COMPACT_INDEX_FORMAT,
    version: header.version,
    byteOrder: header.byteOrder === COMPACT_BYTE_ORDER_CODE ? COMPACT_BYTE_ORDER : "unknown",
    kindDictionaryVersion: header.kindDictionaryVersion,
    valid: header.valid,
    errorCount: header.errorCount,
    root: header.root,
    nodeCount: header.nodeCount,
    tokenCount: header.tokenCount,
    sourceLength: header.sourceLength,
    sourceSha256: header.sourceSha.toString("hex"),
    tokensSha256: header.tokensSha.toString("hex"),
    headerBytes: HEADER_BYTES,
    errorMetadataBytes: header.padding === 0 && header.errorEnd === HEADER_BYTES
      ? 0
      : (header.columnsStart - HEADER_BYTES),
    paddingBytes: header.padding,
    metadataBytes: header.columnsStart,
    columnBytes: header.columnsBytes,
    totalBytes: header.totalBytes,
  };
}

export function encodeCompactIndex(index, tokens, source) {
  validateIndexMetadata(index, tokens, source);
  checkSpellings(tokens, source);
  validateNodesForEncode(index, tokens, source);
  const errors = index.errors;
  const errorBytes = errorMetadataSize(errors);
  const errorBuffers = errors.map((text) => Buffer.from(text, "utf8"));
  const errorEnd = HEADER_BYTES + errorBytes;
  const padding = paddingFor(errorEnd);
  const columnsStart = errorEnd + padding;
  const nodes = index.nodes;
  const nodeCount = nodes.length;
  const columnsBytes = nodeCount * COLUMN_BYTES_PER_NODE;
  const totalBytes = columnsStart + columnsBytes;
  ensure(Number.isSafeInteger(totalBytes), "LENGTH_MISMATCH", "encoded length overflow");
  const sourceHash = sourceIdentitySha256(source);
  const tokenHash = tokenIdentitySha256(tokens);

  const buffer = Buffer.alloc(totalBytes);
  buffer.set(COMPACT_MAGIC_BYTES, HEADER_OFFSETS.magic);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  view.setUint16(HEADER_OFFSETS.version, COMPACT_INDEX_VERSION, true);
  view.setUint8(HEADER_OFFSETS.byteOrder, COMPACT_BYTE_ORDER_CODE);
  view.setUint8(HEADER_OFFSETS.flags, index.valid ? 1 : 0);
  view.setUint16(HEADER_OFFSETS.kindDictionaryVersion, KIND_DICTIONARY_VERSION, true);
  view.setUint16(HEADER_OFFSETS.errorCount, errors.length, true);
  view.setInt32(HEADER_OFFSETS.root, ROOT_SENTINEL, true);
  view.setUint32(HEADER_OFFSETS.nodeCount, nodeCount, true);
  view.setUint32(HEADER_OFFSETS.tokenCount, tokens.length, true);
  view.setUint32(HEADER_OFFSETS.sourceLength, source.length, true);
  buffer.set(sourceHash, HEADER_OFFSETS.sourceSha256);
  buffer.set(tokenHash, HEADER_OFFSETS.tokensSha256);
  let cursor = HEADER_BYTES;
  for (const bytes of errorBuffers) {
    view.setUint32(cursor, bytes.length, true);
    cursor += ERROR_LENGTH_BYTES;
    buffer.set(bytes, cursor);
    cursor += bytes.length;
  }
  const columns = columnOffsets(nodeCount, columnsStart);
  for (let i = 0; i < nodeCount; i++) {
    const node = nodes[i];
    const parent = node.parent === ROOT_SENTINEL ? -1 : node.parent;
    view.setInt32(columns.offsets.parent + i * 4, parent, true);
    view.setUint32(columns.offsets.order + i * 4, node.order, true);
    view.setUint32(columns.offsets.depth + i * 4, node.depth, true);
    view.setUint32(columns.offsets.startToken + i * 4, node.startToken, true);
    view.setUint32(columns.offsets.endToken + i * 4, node.endToken, true);
    view.setInt32(columns.offsets.nameStart + i * 4, node.nameStart === NAME_SENTINEL ? -1 : node.nameStart, true);
    view.setInt32(columns.offsets.nameEnd + i * 4, node.nameEnd === NAME_SENTINEL ? -1 : node.nameEnd, true);
    view.setUint16(columns.offsets.kindId + i * 2, kindIdFor(node.kind), true);
  }
  return buffer;
}

export function decodeCompactIndex(input, context) {
  ensure(input instanceof Uint8Array, "INVALID_INPUT", "compact index must be a byte array");
  ensure(context && typeof context === "object", "INVALID_INPUT", "decode context {source, tokens} is required");
  const { source, tokens } = context;
  checkSource(source);
  checkTokens(tokens, source);
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const header = parseHeader(buffer);
  ensure(header.sourceLength === source.length, "STALE_SOURCE", "source length does not match compact header");
  ensure(header.tokenCount === tokens.length, "STALE_TOKENS", "token count does not match compact header");
  ensure(header.sourceSha.equals(sourceIdentitySha256(source)), "STALE_SOURCE", "source identity does not match compact header");
  ensure(header.tokensSha.equals(tokenIdentitySha256(tokens)), "STALE_TOKENS", "token table identity does not match compact header");

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  checkSpellings(tokens, source);
  const nodeCount = header.nodeCount;
  const tokenCount = tokens.length;
  const columns = columnOffsets(nodeCount, header.columnsStart);
  const spanKeys = tokenSpanKeys(tokens);
  const seenOrder = new Map();
  const path = [];

  // Validate every length, sentinel and range from raw columns before allocating nodes.
  for (let i = 0; i < nodeCount; i++) {
    const kindId = view.getUint16(columns.offsets.kindId + i * 2, true);
    ensure(kindId < KIND_DICTIONARY.length, "INVALID_KIND", "node " + i + " kind id " + kindId + " is unknown");
    const parent = view.getInt32(columns.offsets.parent + i * 4, true);
    ensure(parent >= ROOT_SENTINEL && parent < i, "INVALID_PARENT", "node " + i + " parent " + parent + " is invalid");
    const order = view.getUint32(columns.offsets.order + i * 4, true);
    const seen = seenOrder.get(parent) ?? 0;
    ensure(order === seen, "INVALID_ORDER", "node " + i + " order " + order + " should be " + seen);
    seenOrder.set(parent, seen + 1);
    const depth = view.getUint32(columns.offsets.depth + i * 4, true);
    if (parent === ROOT_SENTINEL) {
      ensure(depth === 0, "INVALID_DEPTH", "root node " + i + " must have depth 0");
    } else {
      const parentDepth = view.getUint32(columns.offsets.depth + parent * 4, true);
      ensure(depth === parentDepth + 1, "INVALID_DEPTH", "node " + i + " depth must follow parent");
    }
    const startToken = view.getUint32(columns.offsets.startToken + i * 4, true);
    const endToken = view.getUint32(columns.offsets.endToken + i * 4, true);
    ensure(startToken < tokenCount, "INVALID_TOKEN_RANGE", "node " + i + " startToken outside token table");
    ensure(endToken > startToken && endToken <= tokenCount - 1,
      "INVALID_TOKEN_RANGE", "node " + i + " endToken outside non-EOF tokens");
    checkPath(path, i, parent, depth, startToken, endToken);
    const derivedStart = tokens[startToken].start;
    const derivedEnd = tokens[endToken - 1].end;
    ensure(derivedStart >= 0 && derivedEnd >= derivedStart && derivedEnd <= source.length,
      "INVALID_SOURCE_BOUNDS", "node " + i + " derived source bounds invalid");
    const nameStart = view.getInt32(columns.offsets.nameStart + i * 4, true);
    const nameEnd = view.getInt32(columns.offsets.nameEnd + i * 4, true);
    const unnamed = nameStart === NAME_SENTINEL && nameEnd === NAME_SENTINEL;
    ensure(unnamed || (nameStart >= 0 && nameEnd > nameStart),
      "INVALID_NAME_RANGE", "node " + i + " name sentinel/range invalid");
    if (!unnamed) {
      ensure(nameStart >= derivedStart && nameEnd <= derivedEnd && nameEnd <= source.length,
        "INVALID_NAME_RANGE", "node " + i + " name span outside node/source bounds");
      ensure(spanKeys.has(nameStart + ":" + nameEnd),
        "INVALID_NAME_RANGE", "node " + i + " name span must align to a token boundary");
    }
  }

  // Decode errors only after metadata and column lengths/ranges pass validation.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const errors = [];
  let cursor = HEADER_BYTES;
  for (let i = 0; i < header.errorCount; i++) {
    const length = view.getUint32(cursor, true);
    cursor += ERROR_LENGTH_BYTES;
    try {
      errors.push(decoder.decode(buffer.subarray(cursor, cursor + length)));
    } catch {
      fail("INVALID_ERRORS", "error metadata is not valid UTF-8");
    }
    cursor += length;
  }

  const nodes = new Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) {
    const kindId = view.getUint16(columns.offsets.kindId + i * 2, true);
    const parent = view.getInt32(columns.offsets.parent + i * 4, true);
    const order = view.getUint32(columns.offsets.order + i * 4, true);
    const depth = view.getUint32(columns.offsets.depth + i * 4, true);
    const startToken = view.getUint32(columns.offsets.startToken + i * 4, true);
    const endToken = view.getUint32(columns.offsets.endToken + i * 4, true);
    const nameStart = view.getInt32(columns.offsets.nameStart + i * 4, true);
    const nameEnd = view.getInt32(columns.offsets.nameEnd + i * 4, true);
    nodes[i] = {
      id: i,
      kind: KIND_DICTIONARY[kindId],
      parent,
      order,
      childOrder: order,
      depth,
      startToken,
      endToken,
      tokenStart: startToken,
      tokenEnd: endToken,
      start: tokens[startToken].start,
      end: tokens[endToken - 1].end,
      nameStart,
      nameEnd,
    };
  }
  return {
    nodes,
    valid: header.valid,
    errors,
    root: header.root,
    nodeCount: header.nodeCount,
    tokenCount: header.tokenCount,
  };
}

export const compactIndexPolicy = Object.freeze({
  optional: true,
  wiredIntoDefault: false,
  ordinaryJsonDefault: true,
  useWhen: "compactTotalBytes < ordinaryJsonIndexBytes",
  note: "Keep the codec optional where header/metadata overhead exceeds JSON savings; ordinary JSON indexes and parseSource remain unchanged.",
});
