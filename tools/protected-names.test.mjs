import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const tool = fileURLToPath(new URL("./protected-names.mjs", import.meta.url));
const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });

test("protected-names: the list from the source, one name a line; a name's line and exit say whether it is protected", () => {
  const listed = run();
  assert.equal(listed.status, 0, listed.stderr);
  assert.ok(listed.stdout.split("\n").includes("let"), listed.stdout);
  const said = (name) => {
    const { status, stdout } = run(name);
    return [status, stdout];
  };
  assert.deepEqual(said("let"), [0, "let is protected (TSV001)\n"]);
  assert.deepEqual(said("notProtected"), [1, "notProtected is not protected\n"]);
});
