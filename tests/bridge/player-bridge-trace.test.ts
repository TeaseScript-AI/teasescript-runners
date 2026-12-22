import assert from "node:assert/strict";
import test from "node:test";

import type { DebugViewRequest } from "../../player/debug/debug-view.js";
import {
  BridgeRequestError,
  connectBridge,
  sendDebugView,
} from "../../player/engine-bridge/client.js";
import { inProcessBridge } from "../helpers/bridge/in-process.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { asMalformed } from "../helpers/bridge/untyped.js";
import {
  buildLoader,
  buildsOf,
  generatedBuildOf,
  preparedBuild,
} from "../helpers/player/generated-builds.js";

/*
 * Debug mode and the view in the host: the script's Debug mode is an op (`setDebugMode`), and Debug's view is made in
 * the host (`debugView`), which refuses malformed arguments before anything runs.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const START = { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT };

/** A message and a button. */
const SCRIPT = 'say "hello", instant\nshowButton "End"\nexit';
const SCRIPT_BUILD = generatedBuildOf(SCRIPT);

const prepared = (bridge: PlayerBridge): Promise<string> => preparedBuild(bridge, SCRIPT_BUILD);

async function worker(): Promise<PlayerBridge> {
  return new PlayerBridge(
    await connectBridge(nodeWorkerPort(PLAYER_WORKER, BUILD, buildsOf(SCRIPT_BUILD)), BUILD),
  );
}

/** `body` on a Worker's backend, ended after it. */
async function onWorker(body: (bridge: PlayerBridge, name: string) => Promise<void>) {
  const remote = await worker();
  try {
    await body(remote, "worker");
  } finally {
    remote.client.terminate();
  }
}

const refusedAs = (code: string) => (error: unknown) =>
  error instanceof BridgeRequestError && error.code === code;

/** What every part of a view asks: recent chat, all variables, and the Stage image. */
const VIEW = {
  messages: { limit: 20, openNewest: true },
  selected: null,
  variables: { filter: "", pages: {} },
  image: true,
  trees: {},
} satisfies DebugViewRequest;

test("setting Debug mode publishes it in one revision, and Debug's view still reads the session once the Playroom stopped it", async () => {
  await onWorker(async (bridge, name) => {
    const started = await bridge.start(await prepared(bridge), START, false);
    const set = await bridge.request(started, "setDebugMode", { on: true });
    const session = bridge.latest(started)!;
    assert.equal(set.kind, "set", name);
    assert.equal(session.state.debugMode, true);
    assert.equal(session.revision, 2);
    // A script error's Open in Debug reads the stopped session (`docs/DEBUGGER.md`, "Playroom Debug").
    await bridge.halt(session);
    const read = await bridge.debugView(session, VIEW, null).then(
      (view) => [view.revision, view.issuer === session.lineage],
      (error: unknown) => error,
    );
    assert.deepEqual(read, [session.revision, true], `${name}: the stopped publication`);
  });
});

test("malformed trace arguments are refused before anything runs", async () => {
  const bridge = await inProcessBridge(undefined, buildLoader(SCRIPT_BUILD));
  const session = await bridge.start(await prepared(bridge), START, false);
  for (const args of [
    null,
    {},
    { on: true },
    { on: 1, intent: 1 },
    { on: true, intent: 0 },
    { on: true, intent: 1.5 },
    { on: true, intent: 1, more: 1 },
  ])
    // Malformed on purpose, as the rest below: the host refuses them.
    await assert.rejects(
      bridge.client.request("debugTracing", asMalformed(args)),
      refusedAs("arguments"),
    );
  for (const args of [
    null,
    {},
    { tracing: null },
    { tracing: { on: true } },
    { tracing: { on: true, intent: 1 }, more: 1 },
  ])
    await assert.rejects(
      bridge.request(session, "restartTrace", asMalformed(args)),
      refusedAs("arguments"),
    );
  for (const args of [null, {}, { on: "yes" }])
    await assert.rejects(
      bridge.request(session, "setDebugMode", asMalformed(args)),
      refusedAs("arguments"),
    );
  const good = VIEW;
  for (const request of [
    null,
    { ...good, image: "yes" },
    { ...good, messages: { limit: 0, openNewest: true } },
    { ...good, messages: { limit: 1.5, openNewest: true } },
    { ...good, selected: { sequence: 1 } },
    { ...good, variables: { filter: 3, pages: {} } },
    { ...good, variables: { filter: "", pages: { a: 0 } } },
    { ...good, trees: { recent: { choices: { a: 1 }, pages: {} } } },
    { ...good, trees: { recent: { choices: {}, pages: {}, more: 1 } } },
    { ...good, more: 1 },
  ])
    // Malformed on purpose, so past `debugView`'s types: the request `debugView` would post.
    await assert.rejects(
      sendDebugView(bridge.client, asMalformed({ request, session: session.id }), {
        after: session.id,
      }),
      refusedAs("arguments"),
      JSON.stringify(request),
    );
  for (const args of [{ request: good }, { session: 1, request: good }])
    await assert.rejects(
      sendDebugView(bridge.client, asMalformed(args), {}),
      refusedAs("arguments"),
    );
});
