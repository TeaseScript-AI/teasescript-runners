/*
 * A release that gives a key a lasting ID finds what an earlier one stored under the name (V30 §14). A Start and a
 * Continue move the values in the store, and each write of a key leaves it one row, so the next Start loads the last
 * value that a player was told is kept, whatever the older release wrote and whether or not the move was done.
 */

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { memoryKeptRoomStore } from "../../player/persistence/kept-sessions.js";
import { activatePlayerRuntimeButton as rawActivatePlayerRuntimeButton } from "../../player/runtime/runtime-adapter.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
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
import { sourceStart } from "../helpers/prepared-plan.js";

// Sessions play their script's generated build.

const activatePlayerRuntimeButton = onHost(rawActivatePlayerRuntimeButton);
const MOVES = [{ from: "points", to: "~k3x9m" }];
const READS = 'let n = load("points~k3x9m", default: 0)\nsay "${n}", instant\nexit';
const SAVES = `showButton "Go"\nsave 42 as "points"\n${READS}`;
const refused = () => Promise.reject(new Error("The storage is full."));

type Host = ReturnType<typeof createHost>["host"];

async function settled(context: TestContext) {
  for (let turn = 0; turn < 3; turn += 1) {
    await acknowledged();
    context.mock.timers.tick(0);
  }
  await acknowledged();
}

async function pressGo(context: TestContext, host: Host) {
  host.update(activatePlayerRuntimeButton(host.session.value!)!.session);
  await settled(context);
}

/** What the next Start of the release says. */
async function nextStart(context: TestContext, host: Host) {
  await start(host, READS);
  await settled(context);
  return said(host.session.value);
}

test("a Start moves an older release's value under the ID in one call, which no save waits for", async (context) => {
  const move = deferred();
  const store = memoryStorage({ points: 7, other: 1 }, undefined, undefined, () => move.promise);
  const { host } = createHost(context, store.provider);
  await host.loadScriptStorage();
  await start(host, READS.replace("exit", 'save n + 1 as "points"\nexit'));
  await settled(context);
  assert.deepEqual(said(host.session.value), ["7"]);
  assert.deepEqual(store.moves, [MOVES]);
  assert.deepEqual(Object.fromEntries(store.entries), { "~k3x9m": 8, other: 1 });
  // Done late, the move finds nothing under the name any more. The next Start moves nothing.
  move.resolve();
  await settled(context);
  assert.deepEqual(await nextStart(context, host), ["8"]);
  assert.equal(store.moves.length, 1);
});

for (const [name, older, unread, moving] of [
  ["an older release saves after the page read the store", "after", false, undefined],
  ["the page could not read the store", "before", true, undefined],
  ["the store refuses the move", "before", false, refused],
] as const)
  test(`a Continue's save is what the next Start loads, where ${name}`, async (context) => {
    let offline = false;
    const loading = () => (offline ? refused() : Promise.resolve());
    const store = memoryStorage({ "~k3x9m": 7 }, undefined, loading, moving);
    const { host } = createHost(context, store.provider);
    const kept = await keptForContinue(await host.bridge, await start(host, SAVES));
    if (older === "before") store.entries.set("points", 12);
    offline = unread;
    await host.loadScriptStorage();
    offline = false;
    host.prepareRestore(await kept());
    if (older === "after") store.entries.set("points", 12);
    await host.activate();
    await settled(context);
    await pressGo(context, host);
    assert.deepEqual(said(host.session.value), ["42"]);
    assert.deepEqual(Object.fromEntries(store.entries), { "~k3x9m": 42 });
    await host.loadScriptStorage();
    assert.deepEqual(await nextStart(context, host), ["42"]);
  });

for (const live of [false, true])
  for (const value of [42, null])
    test(`Debug ${value === null ? "deletes" : "changes"} the value that the next load reads, ${live ? "in a session whose move was refused" : "before a Start"}`, async (context) => {
      const rooms = memoryKeptRoomStore();
      await rooms.create("test", [{ key: "points", value: 7 }], []);
      const { host } = createHost(context, { ...rooms.values("test"), move: refused });
      await host.loadScriptStorage();
      const source = live ? `showButton "Go"\n${READS}` : READS;
      const prepared = await sourceStart(host.bridge, source, () => host.scriptStorageOptions());
      host.prepare({ ...prepared, keys: compileValidPlan(source).keys });
      if (live) await host.activate();
      await settled(context);
      const key = "~k3x9m";
      assert.deepEqual(await host.readSavedData(), [{ key, value: 7 }]);
      const added = await host.editSavedData({ key, value: 1, expected: undefined });
      assert.deepEqual(added, { kind: "changed" });
      const edited = await host.editSavedData({ key, value, expected: 7 });
      assert.deepEqual(edited, { kind: "saved", live });
      if (live) await pressGo(context, host);
      else await host.activate();
      await settled(context);
      const told = [`${value ?? 0}`];
      assert.deepEqual(said(host.session.value), told);
      assert.deepEqual(await nextStart(context, host), told);
    });
