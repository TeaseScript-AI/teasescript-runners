/*
 * A release that gives a key a lasting ID finds what an earlier one stored under the name (V30 §14), and its first keep
 * leaves the key one row, under the ID, so that a later release finds it under another name.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { rowsFromKeys } from "../../player/persistence/browser-database.js";
import { activatePlayerRuntimeButton as rawActivatePlayerRuntimeButton } from "../../player/runtime/runtime-adapter.js";
import { onHost } from "../helpers/player/host-sessions.js";
import { createHost, memoryStorage, said, settled, start } from "../helpers/player/storage-host.js";
import { sourceStart } from "../helpers/prepared-plan.js";

// Sessions play their script's generated build.

const activatePlayerRuntimeButton = onHost(rawActivatePlayerRuntimeButton);
const READS = 'let n = load("points~k3x9m", default: 0)\nsay "${n}", instant\nexit';

test("a Start's first keep moves an older release's value under the ID, and the next release finds it by another name", async (context) => {
  const store = memoryStorage({ points: 7, other: 1 });
  const { host } = createHost(context, store.provider);
  await host.loadScriptStorage();
  await start(host, `showButton "Go"\n${READS}`);
  await settled();
  assert.deepEqual(Object.fromEntries(store.entries), { "~k3x9m": 7, other: 1 });
  await host.toStartPage();
  await host.loadScriptStorage();
  await start(host, READS.replace("points", "score"));
  assert.deepEqual(said(host.session.value), ["7"]);
});

for (const live of [false, true])
  for (const value of [42, null])
    test(`Debug ${value === null ? "deletes" : "changes"} the value that the next load reads, ${live ? "in a session" : "before a Start"}`, async (context) => {
      // A session of a release without the ID saved after one with it.
      const store = memoryStorage({ points: 7, "~k3x9m": 5 });
      const { host } = createHost(context, store.provider);
      await host.loadScriptStorage();
      const source = live ? `showButton "Go"\n${READS}` : READS;
      if (live) await start(host, source);
      else
        host.prepare({
          ...(await sourceStart(host.bridge, source, () => host.scriptStorageOptions())),
          keys: [{ name: "points", lastingId: "k3x9m" }],
        });
      const key = "~k3x9m";
      assert.deepEqual(await host.readSavedData(), [{ key, value: 7 }]);
      const added = await host.editSavedData({ key, value: 1, expected: undefined });
      assert.deepEqual(added, { kind: "changed" });
      if (!live) assert.deepEqual(Object.fromEntries(store.entries), { points: 7, [key]: 5 });
      assert.deepEqual(await host.editSavedData({ key, value, expected: 7 }), { kind: "saved" });
      if (!live)
        assert.deepEqual(Object.fromEntries(store.entries), value === null ? {} : { [key]: value });
      if (live) host.update(activatePlayerRuntimeButton(host.session.value!)!.session);
      else await host.activate();
      assert.deepEqual(said(host.session.value), [`${value ?? 0}`]);
    });

test("an upgrade puts each value that stood under its key's text in the row of that key", async () => {
  const keys = ["a", "a~", "a~~", "Jo~k3x9m", "Jo~k3x9m~"];
  const rows = new Map(keys.map((key) => [key, key]));
  // Requests answer in the order they were made, each callback before the next, as in one IndexedDB transaction.
  const waiting: (() => void)[] = [];
  const request = <T>(work: () => T) => {
    const made: { result?: T; onsuccess?: () => void } = {};
    waiting.push(() => {
      made.result = work();
      made.onsuccess?.();
    });
    return made;
  };
  const store = {
    getAllKeys: () => request(() => [...rows.keys()].sort().map((key) => ["tease", key])),
    get: ([, key]: [string, string]) => request(() => rows.get(key)),
    put: (value: string, [, key]: [string, string]) => request(() => rows.set(key, value)),
    delete: ([, key]: [string, string]) => request(() => rows.delete(key)),
  };
  // EVIDENCE: test: the four calls that the upgrade makes of a store.
  rowsFromKeys(store as never);
  for (let work = waiting.shift(); work !== undefined; work = waiting.shift()) work();
  assert.deepEqual(Object.fromEntries(rows), {
    a: "a",
    "a~~": "a~",
    "a~~~": "a~~",
    "Jo~k3x9m~": "Jo~k3x9m",
    "Jo~k3x9m~~": "Jo~k3x9m~",
  });
});
