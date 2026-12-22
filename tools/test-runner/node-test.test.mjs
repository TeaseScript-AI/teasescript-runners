import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { nodeTestArguments } from "./node-test.mjs";

test("in a queue job node --test runs no more files at once than SX_CORES allows; elsewhere Node's default stands (#6703)", () => {
  // (at two cores one file at a time, on any machine with two CPUs or more)
  assert.deepEqual(nodeTestArguments(["a.test.mjs"], { SX_CORES: "2" }), [
    "--test",
    "--test-concurrency=1",
    "a.test.mjs",
  ]);
  assert.deepEqual(nodeTestArguments(["a.test.mjs"], {}), ["--test", "a.test.mjs"]);
  assert.throws(() => nodeTestArguments([], { SX_CORES: "two" }), /SX_CORES is not a positive/u);
});

test("test:verification and test:families run node --test through the launcher that reads the core hint (#6703)", () => {
  const { scripts } = JSON.parse(
    readFileSync(join(import.meta.dirname, "../../package.json"), "utf8"),
  );
  for (const name of ["test:verification", "test:families"]) {
    assert.match(scripts[name], /node tools\/test-runner\/node-test\.mjs /u, name);
    assert.doesNotMatch(scripts[name], /node --test/u, name);
  }
});
