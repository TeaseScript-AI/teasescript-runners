import assert from "node:assert/strict";
import test from "node:test";

import { NativeObject } from "../../../src/runtime/native/values/native-value.js";
import {
  createActivationRecord,
  createScopeRecord,
  isScopeRecord,
} from "../../../src/runtime/snapshot/save-records.js";
import { readFixtureSave, writeFixtureSave } from "./save-fixture.js";

// Records by first mention, one map for every referrer, and one object per record after reading.

test("a record a frame, a block's slot and a capture name is one object after reading", () => {
  const base = createActivationRecord(0, 0, new Map([["turn", 1]]));
  const hint = createScopeRecord(new Map([["hint", "it is even"]]));
  const text = writeFixtureSave([
    { activation: base, slots: [1, hint, undefined] },
    { activation: base, slots: [hint], captures: [{ name: "hint", scope: hint }] },
  ]);
  assert.ok(
    text.includes(
      '"state":{"chain":[{"activation":0,"slots":[1,{"scope":0},{"unset":true}]},' +
        '{"activation":0,"slots":[{"scope":0}],"captures":[{"name":"hint","scope":0}]}],' +
        '"activations":[{"file":0,"entry":0,"bindings":[{"name":"turn","value":1}]}],' +
        '"scopes":[{"bindings":[{"name":"hint","value":"it is even"}]}]},"checksum":',
    ),
    text,
  );

  const [caller, block] = readFixtureSave(text);
  const shared = caller!.slots[1];
  assert.ok(isScopeRecord(shared));
  assert.notEqual(shared, hint);
  assert.equal(block!.slots[0], shared);
  assert.equal(block!.captures![0]!.scope, shared);
  assert.equal(block!.activation, caller!.activation);
  shared.bindings.set("hint", "changed");
  assert.equal(block!.captures![0]!.scope.bindings.get("hint"), "changed");
});

test("two records with equal contents get two numbers, and the save is the same after reading it", () => {
  const first = createScopeRecord(new Map([["x", new NativeObject()]]));
  const second = createScopeRecord(new Map([["x", new NativeObject()]]));
  const frames = [{ slots: [second, first, second] }];
  const text = writeFixtureSave(frames);
  assert.ok(text.includes('"slots":[{"scope":0},{"scope":1},{"scope":0}]'));
  const [frame] = readFixtureSave(text);
  assert.notEqual(frame!.slots[0], frame!.slots[1]);
  assert.equal(frame!.slots[0], frame!.slots[2]);
  assert.equal(writeFixtureSave([frame!]), text);
  // Scopes and activations are numbered apart.
  const both = writeFixtureSave([{ activation: createActivationRecord(1, 4), slots: [first] }]);
  assert.ok(both.includes('{"activation":0,"slots":[{"scope":0}]}'));
});
