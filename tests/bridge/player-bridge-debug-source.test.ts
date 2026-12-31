import assert from "node:assert/strict";
import test from "node:test";

import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import { BridgeRequestError, connectBridge } from "../../player/engine-bridge/client.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { outcomeLines } from "../../player/debug/random-draw-code.js";
import { listRandomSites } from "../../src/index.js";
import { PROJECT } from "../helpers/bridge/source-ops-project.js";
import { asMalformed } from "../helpers/bridge/untyped.js";
import { buildsOf, generatedBuildOf, preparedBuild } from "../helpers/player/generated-builds.js";
import { factsOf } from "../helpers/plan-facts.js";

/*
 * Debug's source views from the host: `codeLines` numbers and classifies outcomes, and both it and
 * `drawCode` refuse malformed arguments; and the stop dialog's line, which `sourceLine` gives.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const PROJECT_BUILD = generatedBuildOf(PROJECT);

test("outcomes are numbered from the caller's first line, and malformed arguments are refused", async () => {
  const worker = new PlayerBridge(
    await connectBridge(nodeWorkerPort(WORKER, BUILD, buildsOf(PROJECT_BUILD)), BUILD),
  );
  try {
    const plan = await preparedBuild(worker, PROJECT_BUILD);
    const sites = listRandomSites(factsOf(compilePlayerProject(PROJECT).plan!));
    assert.ok(sites.length > 0, "the project draws");
    const lines = (
      await worker.client.request("codeLines", { texts: ['["red", "blue"]', "true"], first: 4 })
    ).result;
    assert.deepEqual(lines, outcomeLines(['["red", "blue"]', "true"], 4));
    assert.deepEqual(
      lines.map(({ number }) => number),
      [4, 5],
    );
    const [source, line] = ['say """\n  for that\n  """', 2];
    assert.deepEqual((await worker.client.request("sourceLine", { source, line })).result, {
      number: line,
      segments: [{ text: "  for that", kind: "string", mark: false }],
    });
    assert.equal((await worker.client.request("sourceLine", { source, line: 4 })).result, null);
    for (const args of [
      { plan, path: "main.tease" },
      { plan, path: "main.tease", site: { ...sites[0]!, line: 0 } },
      { plan: 1, path: "main.tease", site: sites[0]! },
    ])
      // Malformed on purpose, as the rest below: the host refuses them.
      await assert.rejects(
        worker.client.request("drawCode", asMalformed(args)),
        (error: unknown) => error instanceof BridgeRequestError && error.code === "arguments",
      );
    for (const args of [
      { texts: [1], first: 1 },
      { texts: ["x"], first: 1.5 },
    ])
      await assert.rejects(
        worker.client.request("codeLines", asMalformed(args)),
        (error: unknown) => error instanceof BridgeRequestError && error.code === "arguments",
      );
  } finally {
    worker.client.terminate();
  }
});
