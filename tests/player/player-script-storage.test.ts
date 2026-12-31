import assert from "node:assert/strict";
import test from "node:test";

import { memoryKeptSessionStore } from "../../player/persistence/kept-sessions.js";
import { setValues } from "../helpers/player/import-storage.js";
import { storedEntries, storedText, changedKeys } from "../../player/persistence/script-storage.js";
import { serializeValidatedRuntimeJson } from "../../src/canonical-json.js";
import { wholeDuration } from "../../src/duration.js";
import type { SerializableRuntimeValue } from "../../src/index.js";

// Saved values as a database keeps them, each one text, and the store's changes of a scope's. The browser smoke has
// IndexedDB's (`tools/player-smoke/scenarios/storage.mjs`); Node has none.

test("saved values of each kind listed round trip, with lossless string keys", async () => {
  const scope = 'script:"/\udfff';
  const store = memoryKeptSessionStore();
  const entries: { key: string; value: SerializableRuntimeValue }[] = [
    { key: "", value: "an empty key" },
    { key: "number", value: 2.5 },
    { key: "boolean", value: false },
    { key: "list", value: { kind: "list", items: [1, null, "two"] } },
    {
      key: "object",
      value: {
        kind: "object",
        properties: [{ name: "nested", value: { kind: "list", items: [true, null] } }],
      },
    },
    { key: "set", value: { kind: "set", items: ["a", "b"] } },
    { key: "range", value: { kind: "range", start: 2, end: 5, inclusive: true } },
    { key: "duration", value: wholeDuration(1_500) },
    { key: "lone-\ud800-surrogate", value: "kept" },
  ];
  await setValues(store, scope, entries);
  const byKey = entries.toSorted((a, b) => (a.key < b.key ? -1 : 1));
  assert.deepEqual(await store.values(scope).load(), byKey);
});

test("a scope's values load and change apart from another's, an edit only where the stored value is the one expected, and list the scopes that hold any", async () => {
  const store = memoryKeptSessionStore();
  const load = (scope: string) => store.values(scope).load();
  const edit = (
    key: string,
    value: SerializableRuntimeValue,
    expected: SerializableRuntimeValue,
    ...older: string[]
  ) => store.editValue("demo", { rows: [key, ...older], value, expected });
  await setValues(store, "demo2", [{ key: "same", value: 3 }]);
  assert.equal(await edit("same", 1, null), "stored");
  assert.deepEqual(await store.valueScopes(), ["demo", "demo2"]);
  assert.equal(await edit("same", 2, null), "changed");
  assert.equal(await edit("same", 2, 3), "changed");
  assert.deepEqual(await load("demo"), [{ key: "same", value: 1 }]);
  assert.equal(await edit("other", 2, null), "stored");
  assert.equal(await edit("same", null, 1), "stored");
  assert.deepEqual(await load("demo"), [{ key: "other", value: 2 }]);
  // Of a key with several rows the last that stands counts, and one refused leaves them all.
  assert.equal(await edit("~k3x9m", 7, null), "stored");
  const both = await load("demo");
  assert.equal(await edit("~k3x9m", null, 7, "other"), "changed");
  assert.deepEqual(await load("demo"), both);
  assert.equal(await edit("~k3x9m", 9, 2, "other"), "stored");
  assert.deepEqual(await load("demo"), [{ key: "~k3x9m", value: 9 }]);
  await store.clear("demo", false);
  assert.deepEqual(await load("demo"), []);
  assert.deepEqual(await load("demo2"), [{ key: "same", value: 3 }]);
  assert.deepEqual(await store.valueScopes(), ["demo2"]);
});

test("a stored text that is no saved value is left out, the others stay", () => {
  const invalid = [
    42,
    "{",
    "null",
    "[]",
    JSON.stringify({ value: "missing version" }),
    JSON.stringify({ v: 2, value: "wrong version" }),
    JSON.stringify({ v: 1 }),
    JSON.stringify({ v: 1, value: 1, extra: true }),
    JSON.stringify({ v: 1, value: null }),
    JSON.stringify({ v: 1, value: { unexpected: "plain object" } }),
    JSON.stringify({ v: 1, value: { kind: "duration", milliseconds: "not a number" } }),
    JSON.stringify({ v: 1, value: { kind: "list", items: [{ kind: "timerHandle", timerId: 1 }] } }),
  ].map((text, index) => [`invalid-${index}`, text] as const);
  assert.deepEqual(storedEntries([...invalid, ["valid", storedText("kept")]]), [
    { key: "valid", value: "kept" },
  ]);
});

test("a run changed the keys it holds another value under, one added and one deleted included", () => {
  const [one, two] = [storedText(1), storedText(2)];
  const before = [["same", one] as const, ["other", one] as const, ["gone", one] as const];
  const after = [["new", two] as const, ["other", two] as const, ["same", one] as const];
  assert.deepEqual([...changedKeys(before, after)].sort(), ["gone", "new", "other"]);
});

test("a value stored before durations were whole loads whole (#4130)", () => {
  const fraction = (milliseconds: number) => ({ kind: "duration", milliseconds });
  assert.deepEqual(
    storedEntries([
      ["pause", JSON.stringify({ v: 1, value: fraction(0.6) })],
      [
        "pauses",
        JSON.stringify({
          v: 1,
          value: { kind: "set", items: [fraction(0.6), fraction(2), fraction(1)] },
        }),
      ],
    ]),
    [
      { key: "pause", value: wholeDuration(1) },
      { key: "pauses", value: { kind: "set", items: [wholeDuration(1), wholeDuration(2)] } },
    ],
  );
});

test("an edit or a replacement with values that are not script storage changes nothing", async () => {
  const store = memoryKeptSessionStore();
  await setValues(store, "demo", [{ key: "answer", value: 41 }]);
  const handle: SerializableRuntimeValue = { kind: "timerHandle", timerId: 1 };
  // EVIDENCE: test: a value no session makes, given as a provider's caller could, as JSON gives it.
  const fraction = JSON.parse('{"kind":"duration","milliseconds":0.4}') as SerializableRuntimeValue;
  const invalid: { key: string; value: SerializableRuntimeValue }[][] = [
    [{ key: "answer", value: null }],
    [
      { key: "same", value: 1 },
      { key: "same", value: 2 },
    ],
    [{ key: "handle", value: handle }],
    [{ key: "number", value: Number.NaN }],
    [{ key: "pause", value: fraction }],
  ];
  for (const entries of invalid) await assert.rejects(setValues(store, "demo", entries), TypeError);
  const edit = { rows: ["answer"], value: handle, expected: 41 } as const;
  await assert.rejects(store.editValue("demo", edit), TypeError);
  assert.deepEqual(await store.values("demo").load(), [{ key: "answer", value: 41 }]);
});

test("a value nested deeper than native JSON recursion allows is saved and loaded", async () => {
  let value: SerializableRuntimeValue = 1;
  for (let depth = 0; depth < 5_000; depth += 1) value = { kind: "list", items: [value] };
  // Compared as JSON text written without recursion, since a recursive comparison cannot reach the bottom.
  const store = memoryKeptSessionStore();
  await setValues(store, "demo", [{ key: "deep", value }]);
  assert.equal(
    serializeValidatedRuntimeJson(await store.values("demo").load()),
    serializeValidatedRuntimeJson([{ key: "deep", value }]),
  );
});
