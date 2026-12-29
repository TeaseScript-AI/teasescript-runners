import assert from "node:assert/strict";
import baseTest from "node:test";

import { RuntimeFault } from "../../../src/runtime/errors.js";
import { fromCanonical, toCanonical } from "../../../src/runtime/native/values/codec.js";
import type { NativeValue } from "../../../src/runtime/native/values/native-value.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { directState } from "../../helpers/expected-play/direct-state.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The check of a write through a constant whose value the compiler could not tell (V30 §12, Constants), at the entries
// of the three writes, called directly: a property store, an index store and a method that changes its receiver.

const PLAN = compileValidPlan("exit");
const constantWrite = { path: "team[0].names", name: "team", line: 1, file: null };
const FACTS = { place: 0, label: null, name: null, literal: false };

/** A constant's list of a speaker and an object, each with `names`, and a handle on a path into either. */
function team() {
  const { rt } = directState(PLAN);
  const names = (): NativeValue => ["a", "b"];
  rt.declareSpeaker({ name: "vera", properties: [{ name: "names", place: 0 }] }, 0, [names]);
  const data = rt.object({ names: ["names"] }, 0, [names()]);
  const members: NativeValue = [rt.global({ name: "vera" }, 0), data];
  const reach = (member: number, property: boolean) => {
    const handle = rt.prepareValue({ keepsRoot: true, last: false }, 0, members);
    const step = { object: { label: "team" }, index: FACTS, last: !property };
    rt.prepareReceiver(step, 0, handle);
    rt.prepareIndex(step, 0, handle, member);
    if (property)
      rt.prepareProperty({ name: "names", object: { label: "team[0]" }, last: true }, 0, handle);
    return handle;
  };
  const held = (member: number) => {
    const handle = reach(member, true);
    const value = toCanonical(rt.referenceValue({}, 0, handle)!);
    rt.release(handle);
    return value;
  };
  return { rt, reach, held };
}

type Team = ReturnType<typeof team>;
const WRITES: Readonly<Record<string, (team: Team, member: number) => void>> = {
  property: ({ rt, reach }, member) =>
    rt.storeProperty(
      { property: "names", object: 0, requireExisting: false, constantWrite },
      0,
      reach(member, false),
      ["c", "b"],
    ),
  index: ({ rt, reach }, member) =>
    rt.storeIndex({ index: FACTS, object: 0, constantWrite }, 0, reach(member, true), 0, "c"),
  method: ({ rt, reach }, member) => {
    const handle = reach(member, true);
    rt.method(
      {
        name: "remove",
        names: [null],
        labels: [null],
        index: FACTS,
        indexCheck: false,
        receiver: { label: "team[0].names" },
        constantWrite,
      },
      0,
      rt.referenceValue({}, 0, handle)!,
      ["a"],
      handle,
    );
  },
};
const LIST = (...items: string[]) => ({ kind: "list", items });
const stops = (error: unknown) => error instanceof RuntimeFault && error.code === "TSV004";

test("each write goes on where its path reaches a speaker, and stops before it changes data", () => {
  for (const [name, write] of Object.entries(WRITES)) {
    const speaker = team();
    write(speaker, 0);
    assert.deepEqual(speaker.held(0), name === "method" ? LIST("b") : LIST("c", "b"), name);
    const data = team();
    assert.throws(() => write(data, 1), stops, name);
    assert.deepEqual(data.held(1), LIST("a", "b"), name);
  }
});

test("the constant's stop comes before the store's other checks", () => {
  const { rt, reach } = team();
  const missing = { property: "mood", object: 0, requireExisting: true, constantWrite };
  assert.throws(() => rt.storeProperty(missing, 0, reach(1, false), "calm"), stops);
  const target = { index: FACTS, object: 0, constantWrite };
  assert.throws(() => rt.storeIndex(target, 0, reach(1, true), 9, fromCanonical("c")), stops);
});
