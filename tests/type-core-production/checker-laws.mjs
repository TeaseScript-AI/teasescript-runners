// ADR 0033 §§1–3. What a rule has already proved must survive the next alternative.
import assert from "node:assert/strict";
import * as v from "../../dist/src/type-inference/checker/values.js";
import { Known } from "../../dist/src/type-inference/checker/known.js";

export function random(seed) {
  return (items) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return items[(seed >>> 8) % items.length];
  };
}

const price = { step: "property", name: "price" };
const row = (value) => v.objectOf(new Map([["price", { value, presence: "surely" }]]));
const kinds = [
  v.NULL,
  v.OUTSIDE,
  v.UNKNOWN,
  v.WHOLE,
  v.NUMBER,
  v.TEXT,
  v.BOOLEAN,
  v.LIST,
  v.waiting(0),
];
const parts = [v.ITEM, v.KEY, price];
const wrap = [(item) => v.listOf(item), (item) => v.dictOf(item, false), row];

function values(pick, count) {
  const calls = new v.CallKinds();
  const value = () => {
    let one = pick(kinds);
    for (let i = pick([0, 0, 1, 2, 3]); i; i--) one = pick(wrap)(v.join(one, pick(kinds)));
    return one;
  };
  for (let n = 0; n < count; n++) {
    const [a, b, c] = [value(), value(), value()];
    const ab = v.join(a, b);
    assert.ok(v.same(ab, v.join(b, a)));
    assert.equal(v.join(ab, ab), ab);
    assert.ok(v.same(v.join(ab, c), v.join(a, v.join(b, c))));
    const [x, y] = [v.brought(a), v.brought(b)];
    assert.equal(calls.key(x) === calls.key(y), v.same(x, y));
    const steps = [pick(parts), pick(parts)];
    const read = (items) => steps.reduce(v.part, items);
    assert.ok(v.same(read(ab), v.join(read(a), read(b))));
    assert.ok(v.has(read(v.join(v.OUTSIDE, a)), "outside"));
    const type = pick([
      v.WHOLE,
      v.NUMBER,
      v.TEXT,
      v.join(v.WHOLE, v.NULL),
      v.listOf(v.join(v.WHOLE, v.TEXT), true),
    ]);
    const operation = pick([
      v.brought,
      read,
      (one) => v.cut(one, 2),
      (one) => v.limited(one, 2),
      (one) => v.into(one, type),
      (one) => v.arithmetic("+", one, c),
      (one) => v.arithmetic("+", c, one),
      (one) => v.arithmetic("-", one, c),
      (one) => v.tested(one, "without"),
      (one) => v.tested(one, "only"),
      (one) => v.pendingStore(one, 0),
      (one) => v.landed(one, type, false),
      (one) => v.landed(one, type, true),
    ]);
    const result = operation(ab);
    assert.ok(v.covers(result, operation(a)) && v.covers(result, operation(b)));
    assert.ok(v.covers(operation(v.join(ab, c)), result));
    assert.ok(v.fits(v.into(a, type), type));
  }
}

function levels() {
  let [whole, half] = [v.WHOLE, v.NUMBER];
  const waiting = v.waiting(0);
  for (const [i, make] of wrap.entries()) {
    const step = parts[i];
    assert.deepEqual(v.waits(make(waiting)), []);
    assert.deepEqual(v.waits(v.part(make(waiting), step)), [0]);
    const either = v.join(make(whole), waiting);
    assert.deepEqual(v.waits(either), [0]);
    assert.deepEqual(v.waits(v.part(either, step)), [0]);
  }
  for (let n = 0; n <= 12; n++) {
    const down = (one) => Array(n).fill(v.ITEM).reduce(v.part, one);
    assert.ok(v.same(down(whole), v.WHOLE));
    assert.ok(v.same(down(half), v.NUMBER));
    for (let cut = 1; cut < n; cut++) assert.ok(v.has(down(v.cut(half, cut)), "unknown"));
    whole = v.listOf(whole);
    half = v.listOf(half);
  }
  for (const x of [v.WHOLE, v.TEXT, v.BOOLEAN]) {
    for (const y of [v.WHOLE, v.TEXT, v.BOOLEAN]) {
      if (x === y) continue;
      const mixed = v.listOf(v.join(x, y), true);
      const either = v.join(v.listOf(x, true), v.listOf(y, true));
      assert.ok(v.fits(either, mixed));
      assert.ok(!v.fits(mixed, either));
      assert.ok(v.same(v.part(mixed), v.part(either)));
      for (const saved of [v.LIST, v.listOf(x), v.listOf(y)])
        assert.ok(v.same(v.part(v.into(saved, mixed)), v.join(x, y)));
    }
  }
  const both = v.join(row(whole), v.objectOf(new Map()));
  assert.equal(v.presence(both, "price"), "maybe");
  assert.ok(v.same(v.part(both, price), whole));
}

// Solve the same random rings by repeated whole passes after each input changes.
function rings(pick, count) {
  for (let trial = 0; trial < count; trial++) {
    const inputs = [v.waiting(0), v.waiting(1)];
    const lines = inputs.map((_, i) => ({ inputs: [], evaluate: () => inputs[i] }));
    const ids = Array.from({ length: pick([4, 8, 16]) }, (_, i) => i);
    for (let i = inputs.length; i < ids.length; i++) {
      const left = pick(ids),
        right = pick(ids);
      const evaluate = pick([
        (read) => v.join(read(left), read(right)),
        (read) => v.arithmetic("+", read(left), read(right)),
        (read) => v.part(read(left)),
        (read) => v.cut(v.listOf(read(right), true), 3),
      ]);
      lines.push({ inputs: [left, right], evaluate });
    }
    const table = new Known(lines);
    for (const id of [null, 0, 1]) {
      if (id !== null) {
        inputs[id] = pick(kinds.slice(0, -1));
        table.refresh([id]);
      }
      const plain = lines.map(() => v.NONE);
      let changed = true;
      while (changed) {
        changed = false;
        for (const [index, line] of lines.entries()) {
          const next = line.evaluate((j) => plain[j]);
          if (!v.same(next, plain[index])) {
            plain[index] = next;
            changed = true;
          }
        }
      }
      for (const index of ids)
        assert.ok(v.same(plain[index], table.get(index)), "ring " + trial + ", line " + index);
    }
  }
}
export function laws(seed, rounds, graphs) {
  const pick = random(seed);
  levels();
  values(pick, rounds);
  rings(pick, graphs);
  console.log({ seed, rounds, graphs });
}

if (import.meta.main) laws(1482, 6000, 200);
