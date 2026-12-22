import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { DISPOSITIONS } from "../../src/type-inference/core/slice-syntax.js";

// The compiled test runs from dist/tests; the tool and the screen's source live at the checkout root.
const tool = fileURLToPath(new URL("../../../tools/slice-conditions.mjs", import.meta.url));
const screen = fileURLToPath(
  new URL("../../../src/type-inference/core/slice-syntax.ts", import.meta.url),
);

test("--rows prints the real screen's rows: each kind of the built DISPOSITIONS once, in order, with its form", () => {
  const child = spawnSync(process.execPath, [tool, "--file", screen, "--rows"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(child.status, 0, child.stderr);
  const printed = child.stdout
    .trimEnd()
    .split("\n")
    .map((line) => /^(\w+) \(line \d+\): (\w+)/u.exec(line)?.slice(1, 3) ?? [line]);
  assert.deepEqual(
    printed,
    Object.entries(DISPOSITIONS).map(([kind, disposition]) => [kind, disposition.row]),
  );
});
