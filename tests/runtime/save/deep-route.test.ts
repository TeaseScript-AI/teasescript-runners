import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import type { DeepRouteReport } from "./deep-route-cases.js";

// The deep-value cases in Node with a small stack (256 KiB), run once in a child: a list a million levels deep in a slot
// goes through the whole route with the same bytes, and the two writers agree around the native writer's overflow
// depth or, where it does not overflow up to the probe's limit, at that limit. The same cases run in the Workers of
// three browsers through `tools/deep-save-route/`.

let report: DeepRouteReport | undefined;

/** The child's report, run once for both tests. */
function deepRoute(): DeepRouteReport {
  if (report !== undefined) return report;
  const cases = new URL("./deep-route-cases.js", import.meta.url).href;
  const script = `
    const { runDeepRoute } = await import(${JSON.stringify(cases)});
    process.stdout.write(JSON.stringify(runDeepRoute(1_000_000, 100_000)));
  `;
  const child = spawnSync(
    process.execPath,
    ["--stack-size=256", "--input-type=module", "-e", script],
    { encoding: "utf8", timeout: 600_000, maxBuffer: 1 << 20 },
  );
  assert.equal(child.status, 0, child.stderr || String(child.error));
  // EVIDENCE: test fixture: the child writes runDeepRoute's report as JSON.
  report = JSON.parse(child.stdout) as DeepRouteReport;
  return report;
}

test("a list a million levels deep in a slot is written, read and written again with the same bytes", () => {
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
