import assert from "node:assert/strict";
import { test } from "node:test";
import { createSourcePosition, createSourceSpan } from "../../src/source.js";
import { contract } from "../../src/type-inference/checker/contracts.js";
import { NotTaken } from "../../src/type-inference/checker/forms.js";
import { aggregate, Known } from "../../src/type-inference/checker/known.js";
import { CallKinds } from "../../src/type-inference/checker/kinds.js";
import {
  NONE,
  NULL,
  NUMBER,
  TEXT,
  WHOLE,
  KEY,
  UNKNOWN,
  OUTSIDE,
  LIST,
  brought,
  copied,
  covers,
  cut,
  same,
  trace,
  arithmetic,
  dictOf,
  fits,
  into,
  join,
  listOf,
  objectOf,
  operation,
  part,
  presence,
  tested,
  verdict,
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
    (_id, units) => {
      charged += units;
    },
  );
  assert.deepEqual(waits(table.get(2)), [0]);
  const first = charged;
  input = WHOLE;
  table.refresh([0]);
  assert.ok(same(table.get(2), join(WHOLE, NULL)));
  assert.equal(unrelated, 1);
  assert.ok(first > 0 && charged > first);
  assert.throws(() => new Known([{ inputs: [], evaluate: (read) => read(0) }]), /Unlisted input/);
  assert.throws(
    () => new Known([{ inputs: [0], evaluate: (read) => (read(0).length ? NONE : WHOLE) }]),
    /shrank/,
  );
});

test("ADR 0033 §3, a replacement retires old inputs and checks the new ones", () => {
  const visits: number[] = [];
  const table = new Known(
    [
      { inputs: [], evaluate: () => TEXT },
      { inputs: [], evaluate: () => WHOLE },
      { inputs: [0], evaluate: (read) => read(0) },
      { inputs: [2], evaluate: (read) => listOf(read(2)) },
    ],
    (id) => visits.push(id),
  );
  table.replace(2, { inputs: [1], evaluate: (read) => read(1) });
  table.solve();
  assert.deepEqual(table.get(3), listOf(WHOLE));
  visits.length = 0;
  table.refresh([0]);
  assert.deepEqual(visits, [0]);
  table.append([{ inputs: [0, 1, 2, 3, 4], evaluate: (read) => read(5) }]);
  assert.throws(() => table.solve(), /Unlisted input/);
});

test("ADR 0033 §3, adding a caller extends an answer and replacing its input retires only its part", () => {
  const table = new Known([
    { inputs: [], evaluate: () => WHOLE },
    { inputs: [], evaluate: () => waiting(1) },
    aggregate([0]),
    { inputs: [2], evaluate: (read) => listOf(read(2)) },
  ]);
  table.include(2, 1);
  table.solve();
  assert.ok(same(part(table.get(3)), join(WHOLE, waiting(1))));
  table.replace(1, { inputs: [], evaluate: () => TEXT });
  table.solve();
  assert.ok(same(part(table.get(3)), join(WHOLE, TEXT)));
});

test("ADR 0033 §3, adding a wait at another level cannot withdraw the first", () => {
  const below = listOf(waiting(7, 2));
  const beside = join(below, waiting(7, 1));
  const all = cut(beside, 0);
  assert.ok(covers(all, cut(below, 0)));
  assert.ok(covers(all, cut(waiting(7, 1), 0)));
  assert.ok(covers(all, UNKNOWN));
});

test("ADR 0021 rule 1.7, a part remembers how it reached the use", () => {
  const list = trace(listOf(listOf(OUTSIDE)), { captured: 1, lost: true });
  assert.deepEqual(part(part(list)), trace(OUTSIDE, { captured: 1, lost: true }));
  assert.deepEqual(brought(list), brought(listOf(listOf(OUTSIDE))));
  assert.ok(!same(part(listOf(OUTSIDE)), part(listOf(UNKNOWN))));
  const origin = trace(NULL, { cause: 11, unchanged: true, remembered: WHOLE });
  assert.deepEqual(copied(origin), trace(NULL, { cause: 11 }));
  assert.ok(same(brought(origin), NULL));
});

test("V30 §13, an empty store gets a written item union without mixing alternative lists", () => {
  const union = join(WHOLE, TEXT);
  const mixed = listOf(union, true);
  const either = join(listOf(WHOLE, true), listOf(TEXT, true));
  assert.ok(fits(either, mixed));
  assert.ok(!fits(mixed, either));
  assert.equal(verdict(mixed, either), "perhaps");
  assert.equal(verdict(listOf(mixed), listOf(either)), "perhaps");
  assert.ok(same(into(listOf(WHOLE), either), listOf(WHOLE)));
  assert.ok(same(into(LIST, either), either));
  assert.ok(covers(into(join(LIST, listOf(WHOLE, true)), either), into(LIST, either)));
  assert.ok(same(part(into(LIST, mixed)), union));
  assert.ok(same(join(mixed, either), mixed));
});

test("V30 §13, independent operands can disagree where one value used twice always fits", () => {
  const u = join(TEXT, WHOLE);
  assert.equal(operation("+", u, u).answer, "perhaps");
  assert.equal(operation("+", u, u, true).answer, "always");
  assert.ok(same(operation("+", u, TEXT).value, TEXT));
  assert.equal(operation("compare", TEXT, WHOLE).answer, "never");
});

test("ADR 0033 §7, an unrepresentable type cannot silently become an open check", () => {
  const span = createSourceSpan(createSourcePosition(0, 0, 0), createSourcePosition(3, 0, 3));
  const record = objectOf(new Map());
  for (const value of [record, listOf(listOf(join(TEXT, record)))])
    assert.throws(
      () => contract(value, false, span),
      (error) =>
        error instanceof NotTaken && error.span === span && error.message.includes("object"),
    );
  assert.equal(contract(UNKNOWN, false, span), null);
  assert.deepEqual(contract(listOf(UNKNOWN), false, span), { kind: "list", element: null });
});
