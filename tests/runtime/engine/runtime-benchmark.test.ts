import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import baseTest from "node:test";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The compiled test runs from dist/tests; the tool lives in tools/ at the checkout root and reads this build's dist/.
const tool = fileURLToPath(new URL("../../../../tools/benchmark-runtime.mjs", import.meta.url));
const dist = fileURLToPath(new URL("../../..", import.meta.url));
const manifest = fileURLToPath(
  new URL("../../../../benchmarks/runtime/manifest.json", import.meta.url),
);

test("the runtime benchmark's results on generated code equal its baseline (#1693)", () => {
  // The default cases but the two 32,768-value waits, a size the smaller waits already contrast; the CPU comparison
  // keeps them (`benchmarks/runtime/README.md`).
  // EVIDENCE: validation: the benchmark's manifest, whose `cases` the tool reads (`loadCases`).
  const { cases } = JSON.parse(readFileSync(manifest, "utf8")) as {
    cases: { name: string; onDemand?: boolean }[];
  };
  const checked = cases
    .filter((entry) => !entry.onDemand && !entry.name.startsWith("wait-32768-"))
    .map((entry) => entry.name);
  const child = spawnSync(
    process.execPath,
    [tool, "--count-only", "--dist", dist, "--cases", checked.join(",")],
    { encoding: "utf8", timeout: 300_000 },
  );
  assert.equal(child.status, 0, `${child.stdout}${child.stderr}`);
});
