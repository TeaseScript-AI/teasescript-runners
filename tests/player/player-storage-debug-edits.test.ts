/*
 * Debug's edits of saved values on the session host: a running session takes one, and the keep that follows stores it
 * with the session's place; without one, it is stored at once.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { activatePlayerRuntimeButton as rawActivatePlayerRuntimeButton } from "../../player/runtime/runtime-adapter.js";
import type { SerializableRuntimeValue } from "../../src/index.js";
import { wholeDuration } from "../../src/duration.js";
import { cloneGraphDifference } from "../helpers/clone-graph.js";
import { onHost } from "../helpers/player/host-sessions.js";
import { createHost, start, memoryStorage, said } from "../helpers/player/storage-host.js";
import { keptState } from "../helpers/player/state-values.js";
import { sourceStart } from "../helpers/prepared-plan.js";

// Sessions play their script's generated build.

// The adapter's functions, also on the sessions the composables' host holds (`helpers/player/host-sessions.ts`).
const activatePlayerRuntimeButton = onHost(rawActivatePlayerRuntimeButton);

const loadsAroundButton =
  'let first = load("k", default: 0)\nlet go = showButton "Go"\nlet second = load("k", default: 0)\nsay "${first} ${second}", instant\nexit';

test("a running session takes a Debug edit, its keep stores it, and its next load returns it", async (context) => {
  // Debug's storage edit, on the engine Debug runs on (#3027).
  const storage = memoryStorage({ k: 1 });
  const { host } = createHost(context, storage.provider);
  await start(host, loadsAroundButton);
  assert.deepEqual(await host.editSavedData({ key: "k", value: 2, expected: 1 }), {
    kind: "saved",
  });
  assert.deepEqual([...storage.entries], [["k", 2]]);
  assert.deepEqual(keptState(host.session.value!).state.scriptStorage, [{ key: "k", value: 2 }]);
  assert.deepEqual(host.debugEdits.value, { firstEditSceneTimeMs: 0, editCount: 1 });
  // The session's publication carries the mark, as the host keeps it (`HeldSession.marks`).
  assert.deepEqual(host.session.value!.marks.editedWhileDebugging, {
    firstEditSceneTimeMs: 0,
    editCount: 1,
  });
  host.update(activatePlayerRuntimeButton(host.session.value!)!.session);
  assert.deepEqual(said(host.session.value), ["1 2"]);
});

test("a Debug edit 2,000 lists deep is stored, crosses the bridge and reaches the running session (#1877)", async (context) => {
  let deep: SerializableRuntimeValue = 2;
  for (let level = 0; level < 2_000; level += 1) deep = { kind: "list", items: [deep] };
  const storage = memoryStorage({ k: 1 });
  const { host } = createHost(context, storage.provider);
  await start(host, loadsAroundButton);
  assert.deepEqual(await host.editSavedData({ key: "k", value: deep, expected: 1 }), {
    kind: "saved",
  });
  assert.equal(cloneGraphDifference(storage.entries.get("k"), deep), null, "stored");
  const [entry] = keptState(host.session.value!).state.scriptStorage;
  assert.equal(entry?.key, "k");
  assert.equal(cloneGraphDifference(entry?.value, deep), null, "in the host's session");
  assert.deepEqual(host.debugEdits.value, { firstEditSceneTimeMs: 0, editCount: 1 });
});

test("a value the running session changed meanwhile is reported, stored or not, and an edit its keep cannot store says so", async (context) => {
  let refusing = false;
  const storage = memoryStorage({ k: 1 }, undefined, undefined, async () => {
    if (refusing) throw new Error("quota");
  });
  const { host } = createHost(context, storage.provider);
  await start(host, 'showButton "Go"\nsave 5 as "k"\nwait 1 s\nexit');
  host.update(activatePlayerRuntimeButton(host.session.value!)!.session);
  // The script saved 5, which no keep stored yet.
  refusing = true;
  assert.deepEqual(await host.editSavedData({ key: "k", value: 2, expected: 1 }), {
    kind: "changed",
  });
  assert.equal(host.debugEdits.value, null);
  const unsaved = await host.editSavedData({ key: "k", value: 2, expected: 5 });
  assert.deepEqual(unsaved, {
    kind: "failed",
    message: "The running session uses this change, but this browser could not save it.",
  });
  assert.deepEqual(keptState(host.session.value!).state.scriptStorage, [{ key: "k", value: 2 }]);
  assert.deepEqual([...storage.entries], [["k", 1]]);
  refusing = false;
  assert.deepEqual(await host.readSavedData({ asNow: true }), [{ key: "k", value: 2 }]);
});

test("a store's value from before durations were whole is read whole, its own copy unchanged, and edited as read (#4130)", async (context) => {
  const fraction = (milliseconds: number): SerializableRuntimeValue =>
    // EVIDENCE: test: data a store kept before #4130, which no session makes, as JSON gives it.
    JSON.parse(JSON.stringify({ kind: "duration", milliseconds })) as SerializableRuntimeValue;
  const storage = memoryStorage({ k: fraction(0.6) });
  const { host } = createHost(context, storage.provider);
  await host.loadScriptStorage();
  assert.deepEqual(host.scriptStorageOptions().scriptStorage, [
    { key: "k", value: wholeDuration(1) },
  ]);
  assert.deepEqual(storage.entries.get("k"), fraction(0.6), "the read copies the store's value");
  await start(
    host,
    'let first = load("k", default: 0 ms)\nlet go = showButton "Go"\nlet second = load("k", default: 0 ms)\nsay "${first / 1 ms} ${second / 1 ms}", instant\nexit',
  );
  // Debug's Storage tab shows the whole value, and the editor expects to replace what it showed. The editor gives a
  // value it made whole.
  const shown = await host.readSavedData();
  assert.deepEqual(shown, [{ key: "k", value: wholeDuration(1) }]);
  const refused = await host.editSavedData({
    key: "k",
    value: fraction(2.5),
    expected: shown[0]!.value,
  });
  assert.equal(refused.kind, "failed");
  assert.deepEqual(
    await host.editSavedData({ key: "k", value: wholeDuration(3), expected: shown[0]!.value }),
    { kind: "saved" },
  );
  assert.deepEqual(storage.entries.get("k"), wholeDuration(3));
  host.update(activatePlayerRuntimeButton(host.session.value!)!.session);
  assert.deepEqual(said(host.session.value), ["1 3"]);
});

test("without a running session, an edit is stored for the next Start", async (context) => {
  const storage = memoryStorage({ k: 1 });
  const { host } = createHost(context, storage.provider);
  await host.loadScriptStorage();
  assert.deepEqual(await host.editSavedData({ key: "k", value: null, expected: 1 }), {
    kind: "saved",
  });
  assert.deepEqual([...storage.entries], []);
  await start(host, 'let k = load("k", default: 9)\nsay "${k}", instant\nexit');
  assert.deepEqual(said(host.session.value), ["9"]);
  assert.equal(host.debugEdits.value, null);
});

test("a saved value too long to write as text is compared without writing it, so its edit is stored", async (context) => {
  const large: SerializableRuntimeValue = { kind: "list", items: ["too long"] };
  const storage = memoryStorage({ k: large });
  const { host } = createHost(context, storage.provider);
  await host.loadScriptStorage();
  // V8 cannot build a text longer than its limit; this list stands for one whose JSON would be longer.
  const stringify = JSON.stringify;
  context.mock.method(JSON, "stringify", (value: unknown, ...rest: []) => {
    if (typeof value === "object" && value !== null && "items" in value)
      throw new RangeError("Invalid string length");
    return stringify(value, ...rest);
  });
  assert.deepEqual(await host.editSavedData({ key: "k", value: 2, expected: large }), {
    kind: "saved",
  });
  assert.deepEqual([...storage.entries], [["k", 2]]);
});

test("an edit of a session that was replaced or unmounted meanwhile changes neither", async (context) => {
  const storage = memoryStorage({ k: 1 });
  const { host, scope } = createHost(context, storage.provider);
  await start(host, loadsAroundButton);
  const again = await sourceStart(host.bridge, loadsAroundButton, () =>
    host.scriptStorageOptions(),
  );
  // A new run replaces the session before the edit's turn.
  const edit = host.editSavedData({ key: "k", value: 2, expected: 1 });
  host.prepare(again);
  await host.activate();
  assert.equal((await edit).kind, "failed");
  assert.deepEqual([...storage.entries], [["k", 1]]);
  assert.equal(host.debugEdits.value, null);
  const waiting = host.session.value;
  const late = host.editSavedData({ key: "k", value: 2, expected: 1 });
  scope.stop();
  assert.equal((await late).kind, "failed");
  assert.equal(host.session.value, waiting);
  assert.deepEqual([...storage.entries], [["k", 1]]);
});

test("an edit stored while Start is prepared is what that Start loads", async (context) => {
  const storage = memoryStorage({ k: 1 });
  const { host } = createHost(context, storage.provider);
  await host.loadScriptStorage();
  host.prepare(
    await sourceStart(host.bridge, 'let k = load("k", default: 0)\nsay "${k}", instant\nexit', () =>
      host.scriptStorageOptions(),
    ),
  );
  assert.deepEqual(await host.editSavedData({ key: "k", value: 2, expected: 1 }), {
    kind: "saved",
  });
  await host.activate();
  assert.deepEqual(said(host.session.value), ["2"]);
});
