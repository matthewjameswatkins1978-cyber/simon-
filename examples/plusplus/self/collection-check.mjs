// Offline PI-SIMON-008D packet contract, differential, persistence, bounds,
// branching, fixture-trace and report checks.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { plan } from "../../../dist/src/runtime.js";
import { DEFAULT_LIMITS } from "../../../dist/src/core/types.js";
import {
  collectionProgram,
  collectionLimits,
  collectionProgramSource,
  handlerForStrategy,
  COLLECTION_STRATEGIES,
  APPEND_STRATEGIES,
  FLAT_CAPACITY,
  validateBranchOps,
  validateIndexDepths,
  validatePendingOps,
} from "./collection-program.mjs";
import { buildFixtureTraces } from "./collection-traces.mjs";
import { runInProcess, updatesForSize } from "./collection-experiments.mjs";

const reportPath = process.argv.includes("--report")
  ? process.argv[process.argv.indexOf("--report") + 1]
  : fileURLToPath(new URL("collection-report.json", import.meta.url));

function run(strategy, mode, ops, detail = false) {
  const p = plan(collectionProgram, handlerForStrategy(strategy), { mode, ops, detail }, null, collectionLimits);
  if (!p.ok) {
    return {
      planOk: false,
      refusal: { code: p.error?.code ?? "PLAN_REFUSED", category: "budget", message: p.error?.message ?? "" },
      state: null,
      metrics: p.metrics ?? null,
    };
  }
  return {
    planOk: true,
    refusal: p.state && p.state.ok === false ? { code: p.state.reason, category: "collection", message: p.state.reason } : null,
    state: p.state,
    metrics: p.metrics,
  };
}

function refPending(ops) {
  let stack = [1];
  let next = 2;
  for (const n of ops) {
    stack = stack.slice(1);
    if (n > 0) {
      const vals = [];
      for (let j = 0; j < n; j++) vals.push(next + j);
      next += n;
      stack = vals.concat(stack);
    }
  }
  return {
    items: stack,
    size: stack.length,
    top: stack.length ? stack[0] : -1,
    checksum: stack.reduce((a, b) => a + b, 0),
  };
}

function refIndex(depths) {
  let stack = [];
  for (let i = 0; i < depths.length; i++) {
    const d = depths[i];
    const id = i * 100000;
    if (d === 0) {
      stack = [id];
    } else {
      assert.ok(d <= stack.length, "reference depth valid");
      const trimmed = stack.slice(0, d);
      const parent = trimmed[d - 1] + 1;
      stack = trimmed.slice(0, d - 1).concat([parent, id]);
    }
  }
  return {
    items: stack,
    size: stack.length,
    top: stack.length ? Math.floor(stack[stack.length - 1] / 100000) : -1,
    checksum: stack.reduce((a, b) => a + b, 0),
  };
}

function refBranch(n, updates) {
  const oldItems = Array.from({ length: n }, (_, i) => i);
  const newItems = oldItems.slice();
  for (let k = 0; k < updates; k++) {
    const idx = Math.floor(((k + 1) * n) / (updates + 1));
    newItems[idx] = 1000000 + k;
  }
  const oldSum = oldItems.reduce((a, b) => a + b, 0);
  const newSum = newItems.reduce((a, b) => a + b, 0);
  return { oldItems, newItems, oldSum, newSum, size: n };
}

function expectedTailIndexCopies(depths) {
  let size = 0;
  let top = [];
  let tail = [];
  let cp = 0;
  const push = (v) => {
    const tl = top.length;
    if (tl < 16) {
      cp += tl + 1;
      top = [v, ...top];
    } else {
      cp += tail.length + 2;
      tail = [top, ...tail];
      top = [v];
    }
    size += 1;
  };
  const pop = () => {
    if (size === 0) return;
    const tl = top.length;
    if (tl > 1) {
      cp += tl - 1;
      top = top.slice(1);
    } else if (tail.length > 0) {
      cp += tail.length - 1;
      top = tail[0];
      tail = tail.slice(1);
    } else {
      top = [];
      tail = [];
    }
    size -= 1;
  };
  for (let i = 0; i < depths.length; i++) {
    const d = depths[i];
    const id = i * 100000;
    if (d === 0) {
      cp += 1;
      size = 1;
      top = [id];
      tail = [];
    } else {
      while (size > d) pop();
      const tl = top.length;
      if (tl > 1) {
        cp += (tl - 1) + tl;
        top = [top[0] + 1, ...top.slice(1)];
      } else {
        cp += 1;
        top = [top[0] + 1];
      }
      push(id);
    }
  }
  if (size === 0) return cp;
  return cp + 1 + tail.length + 2 * size;
}

const summary = { format: "pi-simon-008d-check-v1", checks: [] };
const check = (name, fn) => {
  fn();
  summary.checks.push(name);
};

check("program/limits", () => {
  assert.equal(collectionProgram.status, "valid");
  assert.ok(collectionProgramSource.length > 10000);
  assert.equal(DEFAULT_LIMITS.maxActionPayloadBytes, 65536);
  assert.equal(DEFAULT_LIMITS.maxStateBytes, 65536);
  assert.equal(collectionLimits.maxActionPayloadBytes, collectionLimits.maxStateBytes);
  assert.equal(collectionLimits.maxActionPayloadBytes, 12000000);
  assert.equal(collectionLimits.maxFuel, 150000000);
  assert.equal(collectionLimits.maxAllocations, 5000000);
  assert.equal(collectionLimits.maxSourceBytes, 90112);
  assert.equal(FLAT_CAPACITY, 64);
  for (const name of ["parse.simon", "resolver.simon", "engine.mjs"]) {
    assert.ok(existsSync(fileURLToPath(new URL(name, import.meta.url))), "accepted file present: " + name);
  }
  assert.equal(readFileSync(fileURLToPath(new URL("parse.simon", import.meta.url))).length, 40198);
  assert.equal(readFileSync(fileURLToPath(new URL("resolver.simon", import.meta.url))).length, 38829);
});

check("pending-order-and-persistence", () => {
  const traces = [
    [],
    [3, 0, 2, 0, 1],
    [1, 2, 0, 0],
    [7, 0, 1, 0, 0, 0],
    [7, 0, 0, 0, 7, 0],
  ];
  for (const ops of traces) {
    const expected = refPending(ops);
    for (const strategy of COLLECTION_STRATEGIES) {
      const r = run(strategy, "pending", ops, true);
      assert.ok(r.planOk, strategy + " pending plan ok");
      if (strategy === "small-flat" && expected.size > FLAT_CAPACITY) {
        assert.equal(r.state.ok, false);
        assert.equal(r.state.reason, "CAPACITY_EXCEEDED");
        continue;
      }
      assert.ok(r.state.ok, strategy + " pending state ok");
      assert.deepEqual(Array.from(r.state.items), expected.items, strategy + " pending order");
      assert.equal(r.state.size, expected.size);
      assert.equal(r.state.top, expected.top);
      assert.equal(r.state.checksum, expected.checksum);
    }
  }
});

check("pending-domain", () => {
  const invalid = [
    { ops: [8], reason: "PENDING_PUSH_OUT_OF_RANGE" },
    { ops: [-1], reason: "PENDING_PUSH_OUT_OF_RANGE" },
    { ops: [1.5], reason: "PENDING_PUSH_OUT_OF_RANGE" },
    { ops: [0, 0], reason: "PENDING_UNDERFLOW" },
    { ops: [0, 1], reason: "PENDING_UNDERFLOW" },
  ];
  for (const item of invalid) {
    const js = validatePendingOps(item.ops);
    assert.equal(js.ok, false, "validatePendingOps " + JSON.stringify(item.ops));
    assert.equal(js.reason, item.reason);
    for (const strategy of COLLECTION_STRATEGIES) {
      const r = run(strategy, "pending", item.ops, true);
      assert.ok(r.planOk, strategy + " invalid pending plan ok");
      assert.equal(r.state.ok, false, strategy + " invalid pending refused " + JSON.stringify(item.ops));
      assert.equal(r.state.reason, item.reason, strategy + " invalid pending reason");
      assert.equal(r.state.size, 0);
      assert.equal(r.state.top, -1);
      assert.deepEqual(Array.from(r.state.items), []);
    }
  }
  assert.equal(validatePendingOps([7]).ok, true);
  const expected = refPending([7]);
  for (const strategy of COLLECTION_STRATEGIES) {
    const r = run(strategy, "pending", [7], true);
    assert.ok(r.planOk && r.state.ok, strategy + " boundary [7] valid");
    assert.deepEqual(Array.from(r.state.items), expected.items);
    assert.equal(r.state.size, expected.size);
    assert.equal(r.state.top, expected.top);
    assert.equal(r.state.checksum, expected.checksum);
  }
});

check("index-domain", () => {
  const invalid = [
    { ops: [0, 2], reason: "INDEX_DEPTH_OUT_OF_RANGE" },
    { ops: [1], reason: "INDEX_DEPTH_OUT_OF_RANGE" },
    { ops: [-1], reason: "INDEX_DEPTH_OUT_OF_RANGE" },
    { ops: [0, 1, 3], reason: "INDEX_DEPTH_OUT_OF_RANGE" },
    { ops: [0, 0.5], reason: "INDEX_DEPTH_OUT_OF_RANGE" },
  ];
  for (const item of invalid) {
    const js = validateIndexDepths(item.ops);
    assert.equal(js.ok, false, "validateIndexDepths " + JSON.stringify(item.ops));
    assert.equal(js.reason, item.reason);
    for (const strategy of COLLECTION_STRATEGIES) {
      const r = run(strategy, "index", item.ops, false);
      assert.ok(r.planOk, strategy + " invalid index plan ok");
      assert.equal(r.state.ok, false, strategy + " invalid index refused " + JSON.stringify(item.ops));
      assert.equal(r.state.reason, item.reason, strategy + " invalid index reason");
      assert.equal(r.state.size, 0);
      assert.equal(r.state.top, -1);
      assert.deepEqual(Array.from(r.state.items), []);
    }
  }
  assert.equal(validateIndexDepths([0, 1, 2]).ok, true);
  const expected = refIndex([0, 1, 2]);
  for (const strategy of COLLECTION_STRATEGIES) {
    const r = run(strategy, "index", [0, 1, 2], false);
    assert.ok(r.planOk && r.state.ok, strategy + " index [0,1,2] valid");
    assert.deepEqual(Array.from(r.state.items), expected.items);
    assert.equal(r.state.size, expected.size);
    assert.equal(r.state.top, expected.top);
    assert.equal(r.state.checksum, expected.checksum);
  }
  assert.equal(run("tail-stack", "index", [0, 1, 2], false).state.copied, 17, "tail index [0,1,2] copy count");
  assert.equal(expectedTailIndexCopies([0, 1, 2]), 17);
});

check("index-order-and-truncation", () => {
  const traces = [
    [],
    [0],
    [0, 1, 2, 2, 1, 0, 1],
    [0, 1, 2, 3, 2, 1, 2, 3, 0],
  ];
  for (const depths of traces) {
    const expected = refIndex(depths);
    for (const strategy of COLLECTION_STRATEGIES) {
      const r = run(strategy, "index", depths, false);
      assert.ok(r.planOk);
      if (strategy === "small-flat" && depths.some((d) => d >= FLAT_CAPACITY)) {
        assert.equal(r.state.ok, false);
        assert.equal(r.state.reason, "CAPACITY_EXCEEDED");
        continue;
      }
      assert.ok(r.state.ok);
      assert.deepEqual(Array.from(r.state.items), expected.items, strategy + " index order");
      assert.equal(r.state.size, expected.size);
      assert.equal(r.state.top, expected.top);
      assert.equal(r.state.checksum, expected.checksum);
    }
  }
});

check("empty-cases", () => {
  for (const strategy of COLLECTION_STRATEGIES) {
    const idx = run(strategy, "index", [], false);
    assert.ok(idx.planOk && idx.state.ok);
    assert.equal(idx.state.size, 0);
    assert.equal(idx.state.top, -1);
    assert.deepEqual(Array.from(idx.state.items), []);
    const app = run(strategy, "append", [0], false);
    assert.ok(app.planOk && app.state.ok);
    assert.equal(app.state.size, 0);
    assert.equal(app.state.top, -1);
    const br = run(strategy, "branch", [0, 0], true);
    assert.ok(br.planOk && br.state.ok);
    assert.equal(br.state.size, 0);
    assert.deepEqual(Array.from(br.state.oldItems), []);
    assert.deepEqual(Array.from(br.state.newItems), []);
    assert.equal(br.state.oldSum, 0);
    assert.equal(br.state.newSum, 0);
    const b = run(strategy, "bounds", [0, 0], false);
    assert.ok(b.planOk && b.state.ok);
    assert.equal(b.state.size, 0);
    assert.equal(b.state.top, -1);
  }
});

check("bounds-and-capacity", () => {
  for (const strategy of COLLECTION_STRATEGIES) {
    for (const [n, idx, expected] of [[5, -1, -1], [5, 0, 0], [5, 4, 4], [5, 5, -1], [0, 0, -1]]) {
      const r = run(strategy, "bounds", [n, idx], false);
      assert.ok(r.planOk && r.state.ok, strategy + " bounds ok");
      assert.equal(r.state.top, expected, strategy + " bounds " + n + "/" + idx);
      assert.equal(r.state.size, n);
    }
  }
  // Small flat list accepts capacity 64 and refuses 65.
  const pending64 = [7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 4];
  const pending65 = [7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 5];
  assert.equal(refPending(pending64).size, 64);
  assert.equal(refPending(pending65).size, 65);
  assert.equal(run("small-flat", "pending", pending64, false).state.ok, true);
  assert.equal(run("small-flat", "pending", pending65, false).state.reason, "CAPACITY_EXCEEDED");
  assert.equal(run("existing", "pending", pending65, false).state.size, 65);
  const index64 = Array.from({ length: 64 }, (_, i) => i);
  const index65 = Array.from({ length: 65 }, (_, i) => i);
  assert.equal(run("small-flat", "index", index64, false).state.size, 64);
  assert.equal(run("small-flat", "index", index65, false).state.reason, "CAPACITY_EXCEEDED");
  assert.equal(run("tail-stack", "index", index65, false).state.size, 65);
  assert.equal(run("small-flat", "append", [64], false).state.size, 64);
  assert.equal(run("small-flat", "append", [65], false).state.reason, "CAPACITY_EXCEEDED");
  assert.equal(run("small-flat", "branch", [64, 2], true).state.ok, true);
  assert.equal(run("small-flat", "branch", [65, 2], false).state.reason, "CAPACITY_EXCEEDED");
  assert.equal(run("small-flat", "bounds", [64, 63], false).state.top, 63);
  assert.equal(run("small-flat", "bounds", [64, 64], false).state.top, -1);
  assert.equal(run("small-flat", "bounds", [65, 0], false).state.reason, "CAPACITY_EXCEEDED");
});

check("branching-and-old-versions", () => {
  for (const [n, updates] of [[5, 2], [10, 3], [64, 2], [1025, 8]]) {
    const expected = refBranch(n, updates);
    for (const strategy of COLLECTION_STRATEGIES) {
      const r = run(strategy, "branch", [n, updates], true);
      assert.ok(r.planOk);
      if (strategy === "small-flat" && n > FLAT_CAPACITY) {
        assert.equal(r.state.ok, false);
        assert.equal(r.state.reason, "CAPACITY_EXCEEDED");
        continue;
      }
      assert.ok(r.state.ok);
      assert.deepEqual(Array.from(r.state.oldItems), expected.oldItems, strategy + " old version preserved n=" + n);
      assert.deepEqual(Array.from(r.state.newItems), expected.newItems, strategy + " branch values n=" + n);
      assert.equal(r.state.oldSum, expected.oldSum);
      assert.equal(r.state.newSum, expected.newSum);
      assert.equal(r.state.size, n);
    }
  }
});

check("branch-domain", () => {
  const invalid = [
    { ops: [2, 3], reason: "BRANCH_UPDATES_OUT_OF_RANGE" },
    { ops: [0, 1], reason: "BRANCH_UPDATES_OUT_OF_RANGE" },
    { ops: [5, 6], reason: "BRANCH_UPDATES_OUT_OF_RANGE" },
    { ops: [5, -1], reason: "BRANCH_UPDATES_OUT_OF_RANGE" },
    { ops: [5, 1.5], reason: "BRANCH_UPDATES_OUT_OF_RANGE" },
    { ops: [-1, 0], reason: "BRANCH_SIZE_INVALID" },
    { ops: [1.5, 0], reason: "BRANCH_SIZE_INVALID" },
  ];
  for (const item of invalid) {
    const js = validateBranchOps(item.ops);
    assert.equal(js.ok, false, "validateBranchOps " + JSON.stringify(item.ops));
    assert.equal(js.reason, item.reason);
    for (const strategy of COLLECTION_STRATEGIES) {
      const r = run(strategy, "branch", item.ops, true);
      assert.ok(r.planOk, strategy + " invalid branch plan ok");
      assert.equal(r.state.ok, false, strategy + " invalid branch refused " + JSON.stringify(item.ops));
      assert.equal(r.state.reason, item.reason, strategy + " invalid branch reason");
      assert.equal(r.state.size, 0);
      assert.equal(r.state.oldSum, 0);
      assert.equal(r.state.newSum, 0);
      assert.deepEqual(Array.from(r.state.oldItems), []);
      assert.deepEqual(Array.from(r.state.newItems), []);
    }
  }
  for (const [n, u] of [[0, 0], [2, 2], [5, 5], [10, 3]]) {
    assert.equal(validateBranchOps([n, u]).ok, true);
    const expected = refBranch(n, u);
    for (const strategy of COLLECTION_STRATEGIES) {
      const r = run(strategy, "branch", [n, u], true);
      assert.ok(r.planOk && r.state.ok, strategy + " branch valid " + n + "/" + u);
      assert.deepEqual(Array.from(r.state.oldItems), expected.oldItems, strategy + " oldItems");
      assert.deepEqual(Array.from(r.state.newItems), expected.newItems, strategy + " newItems");
      assert.equal(r.state.oldSum, expected.oldItems.reduce((a, b) => a + b, 0), strategy + " oldSum actual");
      assert.equal(r.state.newSum, expected.newItems.reduce((a, b) => a + b, 0), strategy + " newSum actual");
    }
  }
  // [2,3] and [0,1] are domain refusals; [2,3] would repeat an index and [0,1] updates an empty base.
  assert.equal(run("existing", "branch", [2, 3], true).state.reason, "BRANCH_UPDATES_OUT_OF_RANGE");
  assert.equal(run("existing", "branch", [0, 1], true).state.reason, "BRANCH_UPDATES_OUT_OF_RANGE");
});

check("append-builder-and-reversal", () => {
  for (const n of [0, 1, 10, 64]) {
    const expected = Array.from({ length: n }, (_, i) => i);
    for (const strategy of ["existing", "builder", "tail-stack", "vector32", "small-flat"]) {
      const r = run(strategy, "append", [n], true);
      assert.ok(r.planOk && r.state.ok);
      assert.deepEqual(Array.from(r.state.items), expected, strategy + " append order n=" + n);
      assert.equal(r.state.checksum, expected.reduce((a, b) => a + b, 0));
      if (strategy === "builder") assert.equal(r.state.copied, n);
    }
  }
  assert.equal(run("small-flat", "append", [65], false).state.reason, "CAPACITY_EXCEEDED");
  // A reverse stack builder still copies its output when materialized.
  const tail = run("tail-stack", "append", [64], false);
  assert.ok(tail.state.copied > 64, "tail reverse materialization copies output");
});

check("fixture-derived-traces", () => {
  const traces = buildFixtureTraces();
  assert.equal(traces.fixtures.length, 7);
  for (const trace of traces.fixtures) {
    const id = trace.fixture.id;
    const pendingOps = trace.pending.ops;
    const depths = trace.index.depths;
    assert.equal(trace.pending.metadata.domainValid, true, id + " pending trace domain valid");
    assert.equal(trace.index.metadata.domainValid, true, id + " index trace domain valid");
    const pRows = {};
    const iRows = {};
    for (const strategy of COLLECTION_STRATEGIES) {
      const p = run(strategy, "pending", pendingOps, false);
      const ix = run(strategy, "index", depths, false);
      assert.ok(p.planOk, id + " pending plan " + strategy);
      assert.ok(ix.planOk, id + " index plan " + strategy);
      pRows[strategy] = p;
      iRows[strategy] = ix;
      if (strategy === "small-flat" && trace.pending.metadata.maxPending > FLAT_CAPACITY) {
        assert.equal(p.state.ok, false, id + " flat pending refusal");
        assert.equal(p.state.reason, "CAPACITY_EXCEEDED");
      } else {
        assert.ok(p.state.ok, id + " pending ok " + strategy);
      }
      if (strategy === "small-flat" && trace.index.metadata.maxDepth >= FLAT_CAPACITY) {
        assert.equal(ix.state.ok, false, id + " flat index refusal");
        assert.equal(ix.state.reason, "CAPACITY_EXCEEDED");
      } else {
        assert.ok(ix.state.ok, id + " index ok " + strategy);
      }
    }
    assert.equal(iRows["tail-stack"].state.copied, expectedTailIndexCopies(depths), id + " tail index copies independent");
    if (id === "self") assert.equal(iRows["tail-stack"].state.copied, 960718, "self tail index copies");
    if (id === "equal-token-deep") assert.equal(iRows["tail-stack"].state.copied, 17829, "deep tail index copies");
    for (const strategy of ["existing", "tail-stack", "vector32"]) {
      assert.ok(pRows[strategy].state.ok, id + " pending ok " + strategy);
      assert.ok(iRows[strategy].state.ok, id + " index ok " + strategy);
      assert.equal(pRows[strategy].state.size, pRows.existing.state.size, id + " pending size " + strategy);
      assert.equal(pRows[strategy].state.top, pRows.existing.state.top, id + " pending top " + strategy);
      assert.equal(pRows[strategy].state.checksum, pRows.existing.state.checksum, id + " pending checksum " + strategy);
      assert.deepEqual(Array.from(iRows[strategy].state.items), Array.from(iRows.existing.state.items), id + " index order " + strategy);
      assert.equal(iRows[strategy].state.top, iRows.existing.state.top, id + " index top " + strategy);
    }
    if (pRows["small-flat"].state.ok) {
      assert.equal(pRows["small-flat"].state.checksum, pRows.existing.state.checksum, id + " flat pending matches");
    }
    if (iRows["small-flat"].state.ok) {
      assert.deepEqual(Array.from(iRows["small-flat"].state.items), Array.from(iRows.existing.state.items), id + " flat index matches");
    }
    // Append builder is linear and matches naive order for fixtures that complete naive.
    const n = trace.fixture.nodes;
    const builder = run("builder", "append", [n], false);
    assert.ok(builder.planOk && builder.state.ok, id + " builder ok");
    assert.equal(builder.state.copied, n);
    const tailAppend = run("tail-stack", "append", [n], false);
    const vecAppend = run("vector32", "append", [n], false);
    assert.ok(tailAppend.planOk && tailAppend.state.ok && vecAppend.planOk && vecAppend.state.ok);
    assert.equal(tailAppend.state.checksum, builder.state.checksum, id + " tail append order");
    assert.equal(vecAppend.state.checksum, builder.state.checksum, id + " vector append order");
    assert.ok(tailAppend.state.copied > n, id + " tail reverse still copies");
    if (n <= 2000) {
      const naive = run("existing", "append", [n], false);
      assert.ok(naive.planOk && naive.state.ok);
      assert.equal(naive.state.copied, n * (n + 1) / 2, id + " naive formula measured");
      assert.equal(naive.state.checksum, builder.state.checksum, id + " naive append order");
    }
    // Branching across the fixture node count, with structural sharing where available.
    const updates = updatesForSize(n);
    const br = {};
    for (const strategy of ["existing", "tail-stack", "vector32"]) {
      const r = run(strategy, "branch", [n, updates], false);
      assert.ok(r.planOk && r.state.ok, id + " branch ok " + strategy);
      br[strategy] = r.state;
    }
    const expectedBranch = refBranch(n, updates);
    assert.equal(br.existing.oldSum, expectedBranch.oldSum, id + " branch oldSum actual contents");
    assert.equal(br.existing.newSum, expectedBranch.newSum, id + " branch newSum actual contents");
    for (const strategy of ["tail-stack", "vector32"]) {
      assert.equal(br[strategy].oldSum, br.existing.oldSum, id + " branch oldSum " + strategy);
      assert.equal(br[strategy].newSum, br.existing.newSum, id + " branch newSum " + strategy);
      assert.equal(br[strategy].size, n);
    }
    if (n > FLAT_CAPACITY) {
      assert.equal(run("small-flat", "branch", [n, updates], false).state.reason, "CAPACITY_EXCEEDED");
    }
  }
});

check("report-contract", () => {
  assert.ok(existsSync(reportPath), "collection report exists at " + reportPath);
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  assert.equal(report.format, "pi-simon-008d-collection-report-v1");
  assert.equal(report.acceptedBase, "81dd07f1224a0e0b49ba5debc19ad5cc316742db");
  assert.equal(report.fixtureFormat, "pi-simon-008a-fixtures-v1");
  assert.equal(report.traceFormat, "pi-simon-008d-traces-v1");
  assert.equal(report.environment.node, process.version);
  assert.equal(report.limits.defaults.maxActionPayloadBytes, 65536);
  assert.equal(report.limits.defaults.maxStateBytes, 65536);
  assert.equal(report.limits.defaults.maxFuel, 50000);
  assert.equal(report.limits.localProfile.maxActionPayloadBytes, 12000000);
  assert.equal(report.limits.localProfile.maxFuel, 150000000);
  assert.ok(report.parameters.pendingTraceDomain.includes("0..7"));
  assert.ok(report.parameters.indexTraceDomain.includes("INDEX_DEPTH_OUT_OF_RANGE"));
  assert.ok(report.parameters.branchDomain.includes("BRANCH_UPDATES_OUT_OF_RANGE"));
  assert.ok(report.methods.pendingDomain.includes("excluded from timed replay"));
  assert.ok(report.methods.indexDomain.includes("excluded from timed replay"));
  assert.ok(report.methods.branchDomain.includes("prevalidated"));
  assert.equal(report.fixtureTraces.length, 7);
  for (const trace of report.fixtureTraces) {
    assert.equal(trace.pending.domainValid, true, trace.fixture.id + " report pending domain valid");
    assert.equal(trace.index.domainValid, true, trace.fixture.id + " report index domain valid");
  }
  assert.deepEqual(report.fixtureTraces.map((f) => f.fixture.id), ["self", "repeat-4", "repeat-8", "repeat-16", "repeat-32", "equal-token-shallow", "equal-token-deep"]);
  assert.equal(report.results.length, 119);
  const keys = new Set();
  for (const row of report.results) {
    const key = row.fixture + "/" + row.workload + "/" + row.strategy;
    assert.ok(!keys.has(key), "duplicate row " + key);
    keys.add(key);
    assert.equal(typeof row.coldMs, "number", key + " coldMs");
    assert.ok(row.coldMs >= 0, key + " coldMs nonnegative");
    if (row.ok) {
      assert.equal(typeof row.warmMedianMs, "number", key + " warmMedianMs");
      assert.ok(Array.isArray(row.warmSamplesMs) && row.warmSamplesMs.length > 0, key + " warm samples");
      assert.equal(typeof row.fuelUsed, "number", key + " fuel");
      assert.equal(typeof row.allocationsUsed, "number", key + " alloc");
      assert.equal(typeof row.copiedElements, "number", key + " copied");
      assert.equal(row.copiedBytesEstimate, row.copiedElements * 8, key + " copied bytes estimate");
    } else {
      assert.ok(row.refusal && typeof row.refusal.code === "string" && row.refusal.code.length > 0, key + " refusal code");
    }
  }
  const row = (fixture, workload, strategy) => report.results.find((r) => r.fixture === fixture && r.workload === workload && r.strategy === strategy);
  assert.equal(row("self", "index", "tail-stack").copiedElements, 960718, "report self tail index copies");
  assert.equal(row("equal-token-deep", "index", "tail-stack").copiedElements, 17829, "report deep tail index copies");
  for (const fixture of ["self", "repeat-4", "repeat-8", "repeat-16", "repeat-32", "equal-token-shallow", "equal-token-deep"]) {
    for (const workload of ["pending", "index"]) {
      const base = row(fixture, workload, "existing");
      assert.ok(base && base.ok, fixture + "/" + workload + " existing ok");
      for (const strategy of ["tail-stack", "vector32"]) {
        const other = row(fixture, workload, strategy);
        assert.ok(other && other.ok, fixture + "/" + workload + " " + strategy + " ok");
        assert.equal(other.size, base.size, fixture + "/" + workload + " size " + strategy);
        assert.equal(other.top, base.top, fixture + "/" + workload + " top " + strategy);
        assert.equal(other.checksum, base.checksum, fixture + "/" + workload + " checksum " + strategy);
      }
      const flat = row(fixture, workload, "small-flat");
      assert.ok(flat, fixture + "/" + workload + " flat row");
      if (fixture === "self" || fixture === "equal-token-deep") {
        assert.equal(flat.ok, false, fixture + "/" + workload + " flat refusal");
        assert.equal(flat.reason, "CAPACITY_EXCEEDED");
      } else {
        assert.equal(flat.ok, true, fixture + "/" + workload + " flat accepted");
        assert.equal(flat.checksum, base.checksum, fixture + "/" + workload + " flat checksum");
      }
    }
  }
  for (const fixture of ["self", "repeat-4", "repeat-8", "repeat-16", "repeat-32", "equal-token-shallow", "equal-token-deep"]) {
    assert.ok(row(fixture, "append", "builder")?.ok, fixture + " builder ok");
    assert.ok(row(fixture, "append", "tail-stack-reverse")?.ok, fixture + " tail reverse ok");
    assert.ok(row(fixture, "append", "vector32")?.ok, fixture + " vector append ok");
    assert.equal(row(fixture, "append", "builder").copiedElements, row(fixture, "append", "builder").size, fixture + " builder copied");
    assert.ok(row(fixture, "append", "tail-stack-reverse").copiedElements > row(fixture, "append", "builder").copiedElements, fixture + " reverse still copies");
    assert.equal(row(fixture, "append", "small-flat").reason, "CAPACITY_EXCEEDED");
  }
  const naiveSelf = row("self", "append", "existing");
  assert.ok(naiveSelf && !naiveSelf.ok);
  assert.equal(naiveSelf.refusal.code, "FUEL_EXHAUSTED");
  assert.equal(naiveSelf.copiedElements, null);
  assert.equal(naiveSelf.naiveCopiesFormulaEstimate, 30081 * 30082 / 2);
  assert.ok(naiveSelf.fuelUsed > 150000000);
  const builderSelf = row("self", "append", "builder");
  assert.ok(builderSelf.ok);
  assert.ok(builderSelf.copiedElements < row("self", "append", "tail-stack-reverse").copiedElements);
  assert.ok(builderSelf.fuelUsed < row("self", "append", "tail-stack-reverse").fuelUsed);
  assert.ok(builderSelf.copiedElements < row("self", "append", "vector32").copiedElements);
  assert.ok(builderSelf.fuelUsed < row("self", "append", "vector32").fuelUsed);
  const naiveRepeat32 = row("repeat-32", "append", "existing");
  assert.ok(naiveRepeat32.ok);
  assert.equal(naiveRepeat32.copiedElements, 1568 * 1569 / 2);
  assert.ok(naiveRepeat32.copiedElements > builderSelf.copiedElements / 100);
  assert.equal(report.highlights.equalToken.pending.ratios["tail-stack"].copiedDeepOverShallow > 1, true);
  assert.equal(report.highlights.equalToken.pending.ratios.existing.copiedDeepOverShallow > 10, true);
  assert.equal(report.highlights.equalToken.index.ratios["tail-stack"].copiedDeepOverShallow > 1, true);
  assert.equal(report.adversarial.smallFlatCapacity.capacity, 64);
  assert.equal(report.adversarial.smallFlatCapacity.indexSelfRefusal.reason, "CAPACITY_EXCEEDED");
  assert.equal(report.adversarial.naiveAppendSelf.ok, false);
  assert.equal(report.adversarial.naiveAppendSelf.reason, "FUEL_EXHAUSTED");
  assert.ok(report.adversarial.vectorPendingSelfOverhead.vectorCopiedElements > report.adversarial.vectorPendingSelfOverhead.existingCopiedElements);
  assert.equal(report.probes.tinyLists.length, 64);
  assert.equal(report.probes.empty.length, 12);
  assert.equal(report.probes.bounds.length, 16);
  for (const e of report.probes.empty) {
    assert.equal(e.ok, true);
    if (e.kind === "index" || e.kind === "append") {
      assert.equal(e.size, 0);
      assert.equal(e.top, -1);
    } else {
      assert.equal(e.size, 0);
      assert.equal(e.oldSum, 0);
      assert.equal(e.newSum, 0);
    }
  }
  for (const b of report.probes.bounds) {
    assert.equal(b.ok, true);
    const expected = b.index >= 0 && b.index < b.n ? b.index : -1;
    assert.equal(b.value, expected, "bounds probe " + b.strategy + "/" + b.index);
  }
  assert.ok(Array.isArray(report.limitations) && report.limitations.length >= 5);
  assert.ok(report.methods.copies.includes("source-level"));
  assert.ok(report.methods.copiedBytes.includes("estimate"));
});

process.stdout.write(JSON.stringify(summary) + "\n");
