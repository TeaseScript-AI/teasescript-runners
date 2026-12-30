// ADR 0033 §§1–3. What a rule has already proved must survive the next alternative.
import assert from "node:assert/strict";
import * as v from "../../dist/src/type-inference/checker/values.js";
import { Known } from "../../dist/src/type-inference/checker/known.js";
import { CallKinds } from "../../dist/src/type-inference/checker/kinds.js";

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
  v.waiting(1, 2),
];
const parts = [v.ITEM, v.KEY, price];
const wrap = [(item) => v.listOf(item), (item) => v.dictOf(item, false), row];

function values(pick, count) {
  const calls = new CallKinds();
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
    // Each operation sees one more alternative at a time (194088).
    const operation = pick([
      v.brought,
      v.copied,
      read,
      (one) => v.cut(one, 2),
      (one) => v.into(one, type),
      (one) => v.arithmetic("+", one, c),
      (one) => v.arithmetic("+", c, one),
      (one) => v.arithmetic("-", one, c),
      (one) => v.tested(one, "without"),
      (one) => v.tested(one, "only"),
      (one) => v.arithmetic("-", c, one),
      (one) => v.trace(one, { lost: true }),
      (one) => v.operation("+", one, one, true).value,
      (one) => v.operation("compare", one, c).value,
    ]);
    let input = v.NONE;
    let last = operation(input);
    for (const added of [a, b, c]) {
      input = v.join(input, added);
      const next = operation(input);
      assert.ok(
        v.covers(next, last) && v.covers(next, operation(added)),
        "a rule took back an answer at round " + n,
      );
      last = next;
    }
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
      assert.ok(!v.same(v.brought(either), v.brought(mixed)));
      const held = v.into(v.listOf(waiting), either);
      assert.deepEqual(v.waits(held), []);
      assert.deepEqual(v.waits(v.part(held)), [0]);
      assert.ok(v.same(v.part(mixed), v.part(either)));
    }
  }
  const both = v.join(row(whole), v.objectOf(new Map()));
  const calls = new CallKinds();
  assert.notEqual(calls.key(v.brought(row(whole))), calls.key(v.brought(both)));
  assert.equal(v.presence(both, "price"), "maybe");
  assert.equal(v.presence(v.join(both, row(half)), "price"), "maybe");
  assert.equal(v.presence(v.join(row(half), row(v.TEXT)), "price"), "surely");
  assert.equal(v.presence(v.objectOf(new Map()), "price"), "not");
  assert.ok(v.same(v.part(both, price), whole));
  const entries = v.join(v.listOf(v.NUMBER), v.dictOf(v.WHOLE));
  assert.ok(v.same(v.part(entries, v.ITEM), v.NUMBER));
  assert.ok(v.same(v.part(entries, v.KEY), v.WHOLE));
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
    const visited = new Set();
    const table = new Known(lines, (id) => visited.add(id));
    for (const id of [null, 0, 1]) {
      if (id !== null) {
        inputs[id] = pick(kinds.slice(0, -2));
        visited.clear();
        table.refresh([id]);
        const affected = new Set([id]);
        for (const dependency of affected)
          for (const row of ids) if (lines[row].inputs.includes(dependency)) affected.add(row);
        for (const row of visited) assert.ok(affected.has(row), "unrelated line " + row + " ran");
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
