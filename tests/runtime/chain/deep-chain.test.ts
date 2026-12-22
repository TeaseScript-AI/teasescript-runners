import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

// No generated frame stands under another on the JavaScript stack. A chain of 4,200 author functions, the deepest
// waiting, runs at `maxCallDepth` 32,768 in a Node process whose stack (`--stack-size=100`, in KiB) holds far fewer
// frames than a native call per level would take. A Chromium Worker runs the same cases as a desktop job.

const RUN = `import { deepChainPlan, runDeepChain } from ${JSON.stringify(
  new URL("./deep-chain-cases.js", import.meta.url).href,
)};
console.log(JSON.stringify(runDeepChain(deepChainPlan(4200), 32768)));`;

test("4,200 chained functions run to the deepest wait and back on a small stack", () => {
  const run = spawnSync(
    process.execPath,
    ["--stack-size=100", "--input-type=module", "--eval", RUN],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), { framesAtWait: 4201, x: 4200 });
});
