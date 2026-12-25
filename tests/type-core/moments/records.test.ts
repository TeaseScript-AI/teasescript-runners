import assert from "node:assert/strict";
import test from "node:test";

import { type Held, Trees } from "../../../src/type-inference/core/moments/maps.js";
import { Records } from "../../../src/type-inference/core/moments/records.js";
import { type Value, Values } from "../../../src/type-inference/core/moments/values.js";
import { kindBits } from "../../../src/type-inference/core/narrowing/kind-bits.js";

test("what was made of the records is handed out only while they stand as they were read, and has whoever takes it asked again", () => {
  const free = (): void => {};
  let node = "first";
  let asks: string[] = [];
  const askers = {
    reads: (stores: Held) => node !== "tired" && asks.push(`${node}: ${stores.id}`) > 0,
    grew: free,
    heldBack: () => void asks.push(`${node}: what is held back`),
  };
  let sets = 0;
  const stores = new Trees<Held>(() => ++sets);
  const values = new Values(free, askers);
  const records = new Records<Value>(free, askers, stores, values);
  const [one, other] = [1, 2].map((store) => stores.of([store], { id: 0, depth: 0 })!);
  const [whole, text] = [values.of(kindBits("integer")), values.of(kindBits("string"))];
  const both = values.join(whole, text);

  const memory = records.memory<Value>();
  const made = (pair: number, work: () => Value): Value => {
    const known = memory.get(pair, 0);
    if (known !== undefined) return known;
    const value = work();
    memory.set(pair, 0, value);
    return value;
  };
  const unread = (): Value => assert.fail("worked out again though no record grew");

  records.add(one!, whole);
  const read = (): Value => {
    records.heldBack();
    return records.give(one!);
  };
  const around = (work: () => Value) => made(2, () => made(1, work));
  assert.equal(around(read), whole);
  // (whoever finds it is asked again as if it had read it itself)
  node = "second";
  asks = [];
  assert.equal(around(unread), whole);
  assert.deepEqual(asks, [`second: ${one!.id}`, "second: what is held back"]);
  records.add(other!, text);
  assert.equal(around(unread), whole);
  records.add(one!, text);
  assert.equal(around(read), both);

  // A record that grows while something is made of it was read as it stood before.
  const early = made(3, () => {
    const given = records.give(other!);
    records.add(other!, whole);
    return given;
  });
  assert.equal(early, text);
  assert.equal(
    made(3, () => records.give(other!)),
    both,
  );

  // What a node that asked too often gets is for no other.
  node = "tired";
  assert.equal(around(read), values.unknown);
  assert.equal(made(4, read), values.unknown);
  node = "second";
  assert.equal(made(4, read), both);
});
