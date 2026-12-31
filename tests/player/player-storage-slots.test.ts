/*
 * A release that gives a key a lasting ID finds what an earlier one stored under the name (V30 §14): the Playroom moves
 * the values in the store at each Start and Continue, before a save of the session.
 */

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { activatePlayerRuntimeButton as rawActivatePlayerRuntimeButton } from "../../player/runtime/runtime-adapter.js";
import { onHost } from "../helpers/player/host-sessions.js";
import {
  acknowledged,
  createHost,
  deferred,
  memoryStorage,
  said,
  start,
} from "../helpers/player/storage-host.js";
import { keptForContinue } from "../helpers/player/worker-topology.js";

// Sessions play their script's generated build.

const activatePlayerRuntimeButton = onHost(rawActivatePlayerRuntimeButton);
const MOVES = [{ from: "points", to: "~k3x9m" }];
const COUNTS =
  'let n = load("points~k3x9m", default: 0)\nsave n + 1 as "points"\nsay "${n}", instant\nexit';

async function settled(context: TestContext) {
  await acknowledged();
  context.mock.timers.tick(0);
  await acknowledged();
}

test("a Start moves an older release's value under the ID in one call, and saves only after it", async (context) => {
  const move = deferred();
  const store = memoryStorage({ points: 7, other: 1 }, undefined, undefined, () => move.promise);
  const { host } = createHost(context, store.provider);
  await host.loadScriptStorage();
  await start(host, COUNTS);
  await settled(context);
  assert.deepEqual(store.moves, [MOVES]);
  assert.deepEqual(store.writes, []);
  move.resolve();
  await settled(context);
  assert.deepEqual(store.writes, [["~k3x9m", 8]]);
  assert.deepEqual(said(host.session.value), ["7"]);
  assert.deepEqual(Object.fromEntries(store.entries), { "~k3x9m": 8, other: 1 });
  // The next Start finds it there: nothing moves.
  await start(host, COUNTS);
  await settled(context);
  assert.equal(store.moves.length, 1);
  assert.deepEqual(said(host.session.value), ["8"]);
});

test("a session whose values could not move plays on, and none of its saves is kept", async (context) => {
  const store = memoryStorage({ points: 7 }, undefined, undefined, () =>
    Promise.reject(new Error("The storage is full.")),
  );
  const { host } = createHost(context, store.provider);
  await host.loadScriptStorage();
  await start(host, COUNTS.replace("exit", 'save 1 as "other"\nexit'));
  await settled(context);
  await settled(context);
  const session = host.session.value!;
  assert.deepEqual(said(session), ["7"]);
  assert.deepEqual(store.writes, []);
  assert.deepEqual(Object.fromEntries(store.entries), { points: 7 });
  assert.deepEqual(
    session.events.flatMap((event) => (event.kind === "developerWarning" ? [event.message] : [])),
    ["points", "other"].map(
      (key) => `save could not persist "${key}", so the previous value is kept.`,
    ),
  );
});

test("a Continue moves what an older release saved meanwhile, and the session keeps its own view", async (context) => {
  const store = memoryStorage({ "~k3x9m": 7 });
  const { host } = createHost(context, store.provider);
  await host.loadScriptStorage();
  const asks = `showButton "Go"\n${COUNTS.replace(/save.*\n/u, "")}`;
  const kept = await keptForContinue(await host.bridge, await start(host, asks));
  store.entries.set("points", 12);
  await host.loadScriptStorage();
  host.prepareRestore(await kept());
  await host.activate();
  await settled(context);
  assert.deepEqual(store.moves, [MOVES]);
  assert.deepEqual(Object.fromEntries(store.entries), { "~k3x9m": 12 });
  host.update(activatePlayerRuntimeButton(host.session.value!)!.session);
  await settled(context);
  assert.deepEqual(said(host.session.value), ["7"]);
});
