import assert from "node:assert/strict";
import test from "node:test";

import { calendarDuration, wholeDuration } from "../../../src/duration.js";
import { fromCanonical } from "../../../src/runtime/native/values/codec.js";
import { NativeObject, type NativeValue } from "../../../src/runtime/native/values/native-value.js";
import {
  createActivationRecord,
  createScopeRecord,
  SaveRecordLookup,
  SaveRecordNumbering,
} from "../../../src/runtime/snapshot/save-records.js";
import {
  readSaveSlot,
  readSaveValue,
  SaveReference,
  writeSaveSlot,
  writeSaveValue,
} from "../../../src/runtime/snapshot/save-values.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { readFixtureSave, writeFixtureSave } from "./save-fixture.js";

// A slot's value and its markers, and the key order a save writes.

type ValueRecord = Exclude<SerializableRuntimeValue, string | number | boolean | null>;

/** One valid value of each kind, its keys in the order a save writes them. */
const SAMPLES = {
  list: { kind: "list", items: [1, "two"] },
  set: { kind: "set", items: [1, 2] },
  dict: { kind: "dict", entries: [{ key: "a", value: 1 }] },
  object: { kind: "object", properties: [{ name: "a", value: true }] },
  range: { kind: "range", start: 1, end: 3, inclusive: true },
  duration: wholeDuration(1500),
  calendarDuration: calendarDuration({ months: 1, days: 2, milliseconds: 3 }),
  angle: { kind: "angle", degrees: 90 },
  date: { kind: "date", year: 2026, month: 11, day: 14 },
  time: { kind: "time", hour: 12, minute: 30, second: 0, millisecond: 5 },
  datetime: {
    kind: "datetime",
    year: 2026,
    month: 11,
    day: 14,
    hour: 12,
    minute: 30,
    second: 0,
    millisecond: 5,
  },
  absoluteDateTime: { kind: "absoluteDateTime", epochMilliseconds: 0 },
  timerHandle: { kind: "timerHandle", timerId: 1 },
  mediaHandle: { kind: "mediaHandle", mediaId: 1 },
  permanentButtonHandle: { kind: "permanentButtonHandle", buttonId: 1 },
  messageHandle: { kind: "messageHandle", messageId: 1 },
  cameraView: { kind: "cameraView" },
  speakerReference: { kind: "speakerReference", speakerId: 0, identifier: "vera" },
  script: { kind: "script", path: "other.tease", lastingId: "9c2ex" },
  regex: { kind: "regex", source: "a+", flags: "i" },
} satisfies { readonly [K in ValueRecord["kind"]]: Extract<ValueRecord, { kind: K }> };

/** `record` with its keys in the opposite order. */
function reversed<T extends object>(record: T): T {
  // EVIDENCE: test fixture: the copy has the same keys and values as `record`, in the opposite order.
  return Object.fromEntries(Object.entries(record).reverse()) as T;
}

test("each kind of value is written with its keys in their order, and read back", () => {
  for (const [kind, sample] of Object.entries(SAMPLES)) {
    const native = readSaveValue(sample);
    assert.equal(JSON.stringify(writeSaveValue(native)), JSON.stringify(sample), kind);
    if (Object.keys(sample).length < 2) continue;
    // A value the engine built with its keys in another order is written in the order.
    const leaf = Object.freeze(reversed(sample));
    if (kind !== "list" && kind !== "set" && kind !== "dict" && kind !== "object")
      // EVIDENCE: test fixture: a frozen record of a kind that holds no values is how a native value holds it.
      assert.equal(
        JSON.stringify(writeSaveValue(leaf as NativeValue)),
        JSON.stringify(sample),
        kind,
      );
  }
  const deepLeaf = fromCanonical({ kind: "list", items: [{ kind: "list", items: [] }] });
  assert.ok(Array.isArray(deepLeaf));
  // EVIDENCE: test fixture: the value read above is a list holding one list.
  (deepLeaf[0] as NativeValue[]).push(Object.freeze(reversed(SAMPLES.range)));
  assert.equal(
    JSON.stringify(writeSaveValue(deepLeaf)),
    `{"kind":"list","items":[{"kind":"list","items":[${JSON.stringify(SAMPLES.range)}]}]}`,
  );
});

test("a slot is a value or one of three markers", () => {
  const records = new SaveRecordNumbering();
  const empty = new SaveRecordLookup([], []);
  assert.deepEqual(writeSaveSlot(undefined, records), { unset: true });
  assert.equal(readSaveSlot({ unset: true }, empty), undefined);
  assert.equal(readSaveSlot(null, empty), null);
  assert.ok(readSaveSlot(SAMPLES.object, empty) instanceof NativeObject);
});

test("a reference marker holds each root form, its path and the speaker it reached, and keeps its record roots as records", () => {
  const scope = createScopeRecord(new Map([["x", 1]]));
  const activation = createActivationRecord(0, 0, new Map([["y", 2]]));
  const path = [
    { kind: "property", name: "a" },
    { kind: "index", index: 2 },
    { kind: "key", key: "" },
  ] as const;
  const slots = [
    new SaveReference({ slot: 0 }, path, undefined, false, null),
    new SaveReference({ scope, name: "x" }, [], undefined, false, null),
    new SaveReference({ activation, name: "y" }, [], undefined, false, { name: "lead", depth: 0 }),
    new SaveReference({ global: "g" }, [], undefined, false, null),
    new SaveReference(null, path, "kept", true, null),
    new SaveReference({ slot: 1 }, [], 3, true, null),
  ];
  const text = writeFixtureSave([{ slots }]);
  assert.ok(
    text.includes(
      '{"reference":{"root":{"slot":0},"path":[{"kind":"property","name":"a"},{"kind":"index","index":2},' +
        '{"kind":"key","key":""}],"detached":false}}',
    ),
  );
  assert.ok(text.includes('{"reference":{"root":null,"path":[{"kind":"property","name":"a"}'));
  const [frame] = readFixtureSave(text);
  const read = frame!.slots;
  assert.ok(read.every((slot) => slot instanceof SaveReference));
  // EVIDENCE: test fixture: the assertion just above found every slot a SaveReference.
  const [bySlot, byScope, byActivation, byGlobal, rootless, detached] = read as SaveReference[];
  assert.deepEqual(bySlot!.path, path);
  assert.deepEqual(byGlobal!.root, { global: "g" });
  assert.ok(byScope!.root !== null && "scope" in byScope!.root);
  assert.equal(byScope!.root.scope.bindings.get("x"), 1);
  assert.ok(byActivation!.root !== null && "activation" in byActivation!.root);
  assert.equal(byActivation!.root.activation.bindings.get("y"), 2);
  assert.deepEqual(byActivation!.speaker, { name: "lead", depth: 0 });
  assert.deepEqual(
    [rootless!.root, rootless!.capturedRoot, rootless!.detached],
    [null, "kept", true],
  );
  assert.deepEqual([detached!.root, detached!.capturedRoot], [{ slot: 1 }, 3]);
  assert.equal(writeFixtureSave([{ slots: read }]), text);
});
