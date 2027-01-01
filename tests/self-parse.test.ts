import test from "node:test";
import { execFileSync } from "node:child_process";

test("Simon++ parses its own scanner and grammar, examples and malformed fixtures", () => {
  execFileSync(process.execPath, ["examples/plusplus/self/verify.mjs"], {
    timeout: 120_000,
    encoding: "utf8",
  });
});
