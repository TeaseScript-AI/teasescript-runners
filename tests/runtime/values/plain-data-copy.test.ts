import assert from "node:assert/strict";
import test from "node:test";

import { createCapturedArray } from "../../../src/external-data-capture.js";
import { NativeSet } from "../../../src/runtime/native/values/native-set.js";
import { NativeObject } from "../../../src/runtime/native/values/native-value.js";
import { copyPlainData, publishResult } from "../../../src/runtime/values/plain-data.js";

// The engine's copies of plain data refuse a class instance, which would otherwise lose its class state: a native
// value's `NativeObject` would keep its fields but lose the entries of its `properties` Map.

const USES = ["publish", "fork", "export"] as const;

test("a copy of plain data refuses a native object instead of emptying it", () => {
  const object = new NativeObject(new Map([["kept", 1]]));
  for (const value of [object, { nested: [object] }, [NativeSet.of([1])]]) {
    for (const use of USES)
      assert.throws(() => copyPlainData(value, use), TypeError, `${use}: ${String(value)}`);
    assert.throws(() => publishResult(value, new Map()), TypeError);
  }
  assert.equal(object.properties.get("kept"), 1);
});

test("plain records, records without a prototype and arrays are copied as before", () => {
  // EVIDENCE: test fixture: a record without a prototype, as captured external data has.
  const bare = Object.assign(Object.create(null) as Record<string, unknown>, { a: 1 });
  const captured = createCapturedArray<number>(2);
  captured[0] = 1;
  captured[1] = 2;
  const value = { record: { b: [1, { c: null }] }, bare, captured };
  for (const use of USES) {
    const copy = copyPlainData(value, use);
    assert.equal(JSON.stringify(copy), JSON.stringify(value));
    assert.notEqual(copy.record, value.record);
    assert.equal(Reflect.getPrototypeOf(copy.bare), null);
    assert.equal(Object.isFrozen(copy.record), use === "publish");
  }
  assert.equal(JSON.stringify(publishResult(value, new Map())), JSON.stringify(value));
});
