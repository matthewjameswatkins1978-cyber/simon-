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

import { checkPure, plan } from "../src/runtime.js";
import { STD_TEXT } from "../src/stdlib/text.js";

test("plain checks need no manifest and reject unavailable host actions", () => {
  assert.equal(checkPure("on go()->list<action>{[]}").status,"valid");
  assert.equal(checkPure("on go()->list<action>{[turtle.forward(1)]}").status,"invalid");
});

test("fields preserve UTF-16 positions and respect limits", () => {
  const c = checkPure("on go(e:{s:text,b:num})->{state:list<{raw:text,start:num,end:num}>,actions:list<action>} { {state:text.fields(e.s,e.b),actions:[]} }",{libraries:[STD_TEXT]});
  assert.equal(c.status,"valid");
  const r=plan(c,"go",{s:" a\t"+String.fromCodePoint(0x1f3b5)+"\r\n",b:10},null);
  assert.ok(r.ok);
  assert.equal(JSON.stringify(r.state),JSON.stringify([{raw:"a",start:11,end:12},{raw:String.fromCodePoint(0x1f3b5),start:13,end:15}]));
  assert.equal(plan(c,"go",{s:"a b",b:0},null,{maxListLength:1}).ok,false);
  assert.equal(plan(c,"go",{s:"a",b:-1},null).ok,false);
});
