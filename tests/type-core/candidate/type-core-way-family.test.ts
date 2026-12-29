// #2660: the route's ways by what a tested value can be, over the generated family of `way-family.ts`, each row's ways
// worked out before the route runs: V30's, or possible where the claim keeps them so.

import assert from "node:assert/strict";
import test from "node:test";

import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { WayFacts } from "../../../src/way-facts.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { ORIGINS, rows, SHAPES, type Row } from "../../helpers/type-core/way-family.js";

const STATEMENT: Partial<Record<Row["origin"], string>> = {
  if: "ifStatement",
  loop: "whileStatement",
  case: "switchStatement",
};

/** The ways the route publishes for a row's one decided construct. */
function published(row: Row, ways: WayFacts): readonly boolean[] | undefined {
  if (row.origin === "operand") {
    assert.equal(ways.operands.size, 1, row.name);
    return [...ways.operands.values()][0];
  }
  const kind = STATEMENT[row.origin];
  assert.ok(kind !== undefined, row.name);
  const found = [...ways.paths].filter(([statement]) => statement.kind === kind);
  assert.equal(found.length, 1, row.name);
  return found[0]![1];
}

test("each way of the family is its row's: a case, an `if`, a `while` and an operand by what its tested value can be (#2660)", () => {
  const family = rows();
  const wrong: string[] = [];
  for (const row of family) {
    const request = coreRequest([{ path: "main.tease", source: row.source }]);
    assert.ok(request !== null, row.source);
    const ways = published(row, CORE_BACKEND.analyze(request).checked.ways);
    if (JSON.stringify(ways) !== JSON.stringify(row.expected))
      wrong.push(`${row.name}: ${JSON.stringify(ways)}, V30 ${JSON.stringify(row.expected)}`);
  }
  assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} of ${family.length} rows`);
  // (each origin and condition shape the family lists as covered has a row)
  for (const [origin, covered] of Object.entries(ORIGINS))
    assert.equal(
      family.some((row) => row.origin === origin),
      covered,
      origin,
    );
  for (const [shape, covered] of Object.entries(SHAPES))
    assert.equal(
      family.some((row) => row.form.split(", ")[0] === shape),
      covered,
      shape,
    );
});

test("a producer that gives no value of a kind the read's answer has leaves the answer's kinds (#2660, design clause 2)", () => {
  // (`n` holds 1.5 and the branch reads it as `integer`: the answers disagree, and the switch keeps every way)
  const source =
    'let n: number = 1.5\nif n is integer {\n  switch n {\n    case 1 {\n      say "x"\n    }\n    default {\n      say "y"\n    }\n  }\n}\nexit\n';
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null);
  const ways = CORE_BACKEND.analyze(request).checked.ways.paths;
  const found = [...ways].filter(([statement]) => statement.kind === "switchStatement");
  assert.deepEqual(
    found.map(([, each]) => [...each]),
    [[true, true]],
  );
});
