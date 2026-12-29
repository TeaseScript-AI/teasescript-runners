import assert from "node:assert/strict";
import { test } from "node:test";
import { Known } from "../../src/type-inference/checker/known.js";
import {
  NONE,
  NULL,
  NUMBER,
  TEXT,
  WHOLE,
  UNKNOWN,
  OUTSIDE,
  CallKinds,
  ITEM,
  KEY,
  LIST,
  arithmetic,
  covers,
  cut,
  dictOf,
  fits,
  has,
  into,
  join,
  landed,
  pendingStore,
  listOf,
  objectOf,
  part,
  presence,
  tested,
  waiting,
  waits,
  waitsIn,
  type Value,
} from "../../src/type-inference/checker/values.js";

test("ADR 0033 §3, a store never takes an answer back as alternatives arrive", () => {
  let seed = 9347;
  const pick = (count: number) => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 8) % count;
  const pool = [
    NULL,
    NUMBER,
    TEXT,
    WHOLE,
    UNKNOWN,
    OUTSIDE,
    waiting(2),
    LIST,
    listOf(TEXT),
    listOf(WHOLE),
    listOf(NUMBER),
  ];
  for (let trial = 0; trial < 1000; trial++) {
    const type = join(pool[pick(pool.length)]!, pool[pick(pool.length)]!);
    const rules = [
      (v: Value) => pendingStore(v, 2),
      (v: Value) => landed(v, type, false),
      (v: Value) => landed(v, type, true),
    ];
    let before = NONE;
    for (let i = 0; i < 8; i++) {
      const next = join(before, pool[pick(pool.length)]!);
      for (const rule of rules) assert.ok(covers(rule(next), rule(before)));
      before = next;
    }
  }
});

test("V30 §11, a half distinguishes calls even in a list inside another list", () => {
  const kinds = new CallKinds();
  const first = kinds.key(listOf(listOf(join(WHOLE, TEXT))));
  assert.equal(first, kinds.key(listOf(listOf(join(TEXT, WHOLE)))));
  assert.notEqual(first, kinds.key(listOf(listOf(join(TEXT, NUMBER)))));
});

test("V30 §13, a union of lists excludes a list mixing the two item types", () => {
  const either = join(listOf(WHOLE), listOf(TEXT));
  const mixed = listOf(join(WHOLE, TEXT));
  assert.equal(fits(either, mixed), true);
  assert.equal(fits(mixed, either), false);
  assert.deepEqual(part(either, ITEM), join(WHOLE, TEXT));
  assert.equal(covers(join(join(WHOLE, NULL), join(NULL, TEXT)), NULL), true);
  assert.deepEqual(into(listOf(NONE, true), mixed), listOf(join(WHOLE, TEXT), true));
});

test("ADR 0033 §3, a pending property leaves its siblings and parent known", () => {
  const info = objectOf(
    new Map([
      ["price", { presence: "surely", value: dictOf(NUMBER, false) }],
      ["owner", { presence: "surely", value: waiting(1) }],
    ]),
  );
  const optional = join(info, objectOf(new Map()));
  assert.equal(presence(info, "price"), "surely");
  assert.equal(presence(optional, "price"), "maybe");
  assert.deepEqual(waits(info), []);
  assert.deepEqual([...waitsIn(info)], [1]);
  assert.deepEqual(part(part(optional, { step: "property", name: "price" }), KEY), NUMBER);
  assert.deepEqual(part(cut(listOf(NUMBER), 1)), UNKNOWN);
  assert.ok(has(part(join(OUTSIDE, UNKNOWN)), "outside"));
  assert.deepEqual(arithmetic("+", TEXT, waiting(2)), TEXT);
  assert.deepEqual(tested(join(NULL, WHOLE), "without"), WHOLE);
});

test("ADR 0033 §3, settling an input restarts the ring and keeps unrelated answers", () => {
  let input: Value = waiting(0);
  let unrelated = 0;
  let charged = 0;
  const table = new Known(
    [
      { inputs: [], evaluate: () => input },
      { inputs: [0, 2], evaluate: (read) => join(read(0), read(2)) },
      { inputs: [1], evaluate: (read) => join(read(1), NULL) },
      {
        inputs: [],
        evaluate: () => {
          unrelated++;
          return TEXT;
        },
      },
    ],
    (units) => {
      charged += units;
    },
  );
  assert.deepEqual(waits(table.get(2)), [0]);
  const first = charged;
  input = WHOLE;
  table.refresh([0]);
  assert.deepEqual(table.get(2), join(WHOLE, NULL));
  assert.equal(unrelated, 1);
  assert.ok(first > 0 && charged > first);
  assert.throws(
    () => new Known([{ inputs: [], evaluate: (read) => read(0) }]),
    /outside the dependencies/,
  );
  assert.throws(
    () => new Known([{ inputs: [0], evaluate: (read) => (read(0).length ? NONE : WHOLE) }]),
    /shrank/,
  );
});
