import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import type { DeepRouteReport } from "./deep-route-cases.js";

// The deep-value cases in Node with a small stack (256 KiB), once, in a child: a slot's deep list
// through the whole route, and the two writers around the native writer's overflow depth, or at the
// probe's limit where it does not overflow. The child's time limit fails a far slower walk, such as
// one quadratic in the depth. `tools/deep-save-route/` runs the cases in browsers' Workers.

let report: DeepRouteReport | undefined;

/** The child's report, run once for both tests. */
function deepRoute(): DeepRouteReport {
  if (report !== undefined) return report;
  const cases = new URL("./deep-route-cases.js", import.meta.url).href;
  const script = `
    const { runDeepRoute } = await import(${JSON.stringify(cases)});
    process.stdout.write(JSON.stringify(runDeepRoute(200_000, 100_000)));
  `;
  const child = spawnSync(
    process.execPath,
    ["--stack-size=256", "--input-type=module", "-e", script],
    { encoding: "utf8", timeout: 24_000, maxBuffer: 1 << 20 },
  );
  assert.equal(child.status, 0, child.stderr || String(child.error));
  // EVIDENCE: test fixture: the child writes runDeepRoute's report as JSON.
  report = JSON.parse(child.stdout) as DeepRouteReport;
  return report;
}

test("a list 200,000 levels deep in a slot is written, read and written again with the same bytes", () => {
  const routes = deepRoute().cases.filter((result) => result.name.startsWith("route "));
  assert.equal(routes.length, 1);
  assert.equal(routes[0]!.outcome, "same bytes", routes[0]!.detail);
});

test("the native and the iterative writer write the same bytes around the native writer's limit", () => {
  const { nativeOverflowDepth, cases } = deepRoute();
  const writers = cases.filter((result) => result.name.startsWith("writers "));
  assert.deepEqual(
    writers.map((result) => result.name.slice(0, result.name.indexOf(":"))).sort(),
    nativeOverflowDepth === null
      ? ["writers at the probe limit"]
      : ["writers over the overflow", "writers under the overflow"],
  );
  for (const result of writers)
    assert.equal(result.outcome, "same bytes", `${result.name}: ${result.detail}`);
});
