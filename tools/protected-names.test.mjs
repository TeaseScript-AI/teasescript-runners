import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const tool = fileURLToPath(new URL("./protected-names.mjs", import.meta.url));
const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });

test("protected-names: the list from the source, one name a line; a name's exit says whether it is protected", () => {
  const listed = run();
  assert.equal(listed.status, 0, listed.stderr);
  assert.ok(listed.stdout.split("\n").includes("let"), listed.stdout);
  assert.deepEqual([run("let").status, run("notProtected").status], [0, 1]);
});
