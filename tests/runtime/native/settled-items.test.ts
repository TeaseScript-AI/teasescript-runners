import assert from "node:assert/strict";
import test from "node:test";

import type { PlanSourceLocation, TypePlan } from "../../../src/plan/model.js";
import { fromCanonical } from "../../../src/runtime/native/values/codec.js";
import type { NativeValue } from "../../../src/runtime/native/values/native-value.js";
import {
  keepContents,
  putBackContents,
  type KeptContents,
} from "../../../src/runtime/native/operations/kept-contents.js";
import { settleItems } from "../../../src/runtime/native/operations/settled-items.js";
import { assertValueType } from "../../../src/runtime/values/value-types.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";

// An add's comparison with the kinds a list's items settle (#3706, V30 §12): each rule on its own items, a batch and a
// failed add settling nothing, and a list that lost its fold folding its items again.

const SPAN: PlanSourceLocation = { so: 0, eo: 1, sl: 0, sc: 0, el: 0, ec: 1 };
const mismatch = (value: SerializableRuntimeValue, type: TypePlan): void =>
  assertValueType(value, { type, place: "an element of 'rows'" }, SPAN);
const object = (
  properties: Record<string, SerializableRuntimeValue>,
): SerializableRuntimeValue => ({
  kind: "object",
  properties: Object.entries(properties).map(([name, value]) => ({ name, value })),
});

/** Adds each batch to `list` as the native add does: compared, appended, committed; `null` where it was taken. */
function add(list: NativeValue[], ...items: SerializableRuntimeValue[]): string | null {
  const values = items.map(fromCanonical);
  try {
    const settled = settleItems(list, values, () => {}, mismatch);
    list.push(...values);
    settled.commit();
    return null;
  } catch (error) {
    assert.ok(error instanceof Error && "code" in error, String(error));
    return `${String(error.code)} ${error.message}`;
  }
}

test("each path settles on its first non-null value, whole and non-whole numbers alike, null and a missing property fitting", () => {
  const rows: NativeValue[] = [];
  assert.equal(add(rows, null), null);
  assert.equal(add(rows, object({ part: null })), null);
  assert.equal(add(rows, object({ part: object({ key: 1 }) })), null);
  assert.equal(add(rows, object({ part: object({ key: 2.5 }), more: "a" })), null);
  assert.equal(add(rows, object({ elsewhere: true }), object({ part: null }), null), null);
  assert.match(add(rows, object({ part: object({ key: "one" }) })) ?? "", /^TSR058 /u);
  assert.match(add(rows, object({ more: 1 })) ?? "", /^TSR058 /u);
  assert.match(add(rows, "text") ?? "", /^TSR058 /u);
});

test("handles of one kind fit each other, and one of another kind is TSR058", () => {
  const rows: NativeValue[] = [];
  assert.equal(
    add(rows, { kind: "timerHandle", timerId: 1 }, { kind: "timerHandle", timerId: 2 }),
    null,
  );
  assert.match(add(rows, { kind: "permanentButtonHandle", buttonId: 1 }) ?? "", /^TSR058 /u);
});

test("a batch that fails at a later item, and an add that fails after its comparison, settle nothing", () => {
  const rows: NativeValue[] = [];
  assert.match(add(rows, object({ a: "x" }), object({ a: 1 })) ?? "", /^TSR058 /u);
  assert.equal(rows.length, 0);
  const settled = settleItems(rows, [fromCanonical(object({ a: 1 }))], () => {}, mismatch);
  settled.undo();
  assert.equal(add(rows, object({ a: "x" })), null);
});

test("a list given back its earlier items, or one with no fold, folds its items again and compares them", () => {
  const rows: NativeValue[] = [];
  assert.equal(add(rows, object({ a: "x" })), null);
  const kept: KeptContents = new Map();
  keepContents(kept, rows);
  // (a stage that takes the item out and adds one of another kind, then gives the list its item back)
  rows.pop();
  assert.equal(add(rows, object({ a: 1 })), null);
  putBackContents(kept);
  assert.equal(add(rows, object({ a: "y" })), null);
  const restored = [object({ a: 1 }), object({ a: "x" })].map(fromCanonical);
  assert.match(add(restored, object({ a: 2 })) ?? "", /^TSR058 /u);
});
