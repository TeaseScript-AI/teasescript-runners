import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

test("a test file that loads a module of a built dist/ fails, as in CI, where nothing is built yet; one that starts a program loading it passes (#7706)", (t) => {
  const root = mkdtempSync(join(tmpdir(), "node-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "dist"));
  for (const [file, text] of [
    ["dist/built.js", "export const built = 1;\n"],
    ["loads.test.mjs", 'import "./dist/built.js";\n'],
    [
      "starts.test.mjs",
      'import { execFileSync } from "node:child_process";\nexecFileSync(process.execPath, ["program.mjs"]);\n',
    ],
    ["program.mjs", 'import "./dist/built.js";\n'],
  ])
    writeFileSync(join(root, file), text);
  const run = (...files) =>
    spawnSync(process.execPath, [join(import.meta.dirname, "node-test.mjs"), ...files], {
      cwd: root,
      encoding: "utf8",
      // (Node's runner skips the files of a run started inside another's test)
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    });
  const failed = run("loads.test.mjs");
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /\.\/dist\/built\.js, which \S+ imports, is in dist\//u);
  const started = run("starts.test.mjs");
  assert.equal(started.status, 0, started.stdout);
  // (a path that matches nothing beside one that does, which Node passes)
  const absent = run("starts.test.mjs", "absent.test.mjs", "none/*.test.mjs");
  assert.deepEqual(
    [absent.status, absent.stdout, absent.stderr],
    [
      1,
      "",
      "node-test: no test file matches 'absent.test.mjs'\nnode-test: no test file matches 'none/*.test.mjs'\n",
    ],
  );
  // (Node's own options, one with its value apart, are no paths)
  const options = ["--experimental-test-module-mocks", "--no-warnings", "--test-timeout", "60000"];
  const optioned = run(...options, "starts.test.mjs");
  assert.equal(optioned.status, 0, optioned.stderr);
  assert.equal(run(...options, "starts.test.mjs", "absent.test.mjs").status, 1);
});
