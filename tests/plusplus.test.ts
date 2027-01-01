import test from "node:test";
import { execFileSync } from "node:child_process";

test("Simon++ score diagnostics, arithmetic token parity and bounded steps", () => {
  execFileSync(process.execPath, ["examples/plusplus/demo.mjs"], { timeout: 15000 });
});

import assert from "node:assert/strict";
import { build } from "esbuild";

test("Simon++ core and runtime bundle without host implementation", async () => {
  for (const entry of ["src/core/index.ts", "src/runtime.ts"]) {
    const result = await build({entryPoints:[entry],bundle:true,write:false,
      platform:"browser",format:"esm",metafile:true});
    const hostFiles = Object.keys(result.metafile.inputs).filter(path =>
      path.replaceAll("\\", "/").includes("src/host/"));
    assert.deepEqual(hostFiles, []);
  }
});
