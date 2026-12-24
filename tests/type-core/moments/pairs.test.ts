import assert from "node:assert/strict";
import test from "node:test";

import { BudgetExhausted } from "../../../src/type-inference/core/budget.js";
import { Pairs } from "../../../src/type-inference/core/moments/pairs.js";

test("a table of pairs gives each pair its own value however many it holds, and nothing for a pair it was not given", () => {
  const pairs = new Pairs<string>();
  const numbers = Array.from({ length: 6 }, (_, at) => at);
  const each = (of: (left: number, right: number) => void): void => {
    for (const left of numbers) for (const right of numbers) of(left, right);
  };
  each((left, right) => {
    if (left !== right) pairs.set(left, right, `${left}, ${right}`);
  });
  const wrong: string[] = [];
  each((left, right) => {
    const given = pairs.get(left, right);
    if (given !== (left === right ? undefined : `${left}, ${right}`))
      wrong.push(`${left}, ${right}: ${given}`);
  });
  assert.deepEqual(wrong, []);
});

test("a pair that does not fit in 32 bits stops the analysis as its work limit does, and never reads as another pair", () => {
  const pairs = new Pairs<string>();
  const least = -(2 ** 31);
  pairs.set(least, 1, "left");
  pairs.set(1, least, "right");
  pairs.set(7, 7, "both");
  // (each reads as one of those pairs by its last 32 bits)
  const tooLarge = [
    { left: -least, right: 1 },
    { left: 1, right: -least },
    { left: 2 ** 32 + 7, right: 7 },
  ];
  for (const { left, right } of tooLarge) {
    assert.equal(pairs.get(left, right), undefined);
    assert.throws(
      () => pairs.set(left, right, "another"),
      (error) => error instanceof BudgetExhausted && error.limit === "work",
    );
  }
  assert.deepEqual(
    [pairs.get(least, 1), pairs.get(1, least), pairs.get(7, 7)],
    ["left", "right", "both"],
  );
});
