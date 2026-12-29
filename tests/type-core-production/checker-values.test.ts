import assert from "node:assert/strict";
import { test } from "node:test";
import { Known } from "../../src/type-inference/checker/known.js";
import {
  NONE,
  NULL,
  NUMBER,
  TEXT,
  WHOLE,
  CallKinds,
  KEY,
  arithmetic,
  dictOf,
  fits,
  into,
  join,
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

test("V30 §11, a half distinguishes calls even in a list inside another list", () => {
  const kinds = new CallKinds();
  const first = listOf(listOf(join(WHOLE, TEXT)));
  const wider = listOf(listOf(join(TEXT, NUMBER)));
  assert.equal(kinds.key(first), kinds.key(listOf(listOf(join(TEXT, WHOLE)))));
  assert.ok(fits(first, wider));
  assert.notEqual(kinds.key(first), kinds.key(into(first, wider)));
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
  assert.deepEqual([...waitsIn(info)], [1]);
  assert.deepEqual(part(part(optional, { step: "property", name: "price" }), KEY), NUMBER);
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
