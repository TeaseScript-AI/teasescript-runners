import assert from "node:assert/strict";
import test from "node:test";

import {
  candidate,
  insideSlice,
  runWith,
  sited,
} from "../../helpers/type-core/type-core-candidate-setup.js";

// V30 §3: a unary `+` gives its operand unchanged, so it takes what a unary `-` takes (the runtime's `unaryValue`): a
// known operand is a known value with no warning, and an unsettled one is checked when it runs, with the warning a
// unary `-` gives there (#5917).

const UNSETTLED = "[hostValue][0]";

test("a unary + of a known operand gives that value, with no diagnostic, inside ${…} and with a unit after it", () => {
  for (const [source, says] of [
    ['say "${+2}"', ["2"]],
    ['say "${+2.5}"', ["2.5"]],
    ["say +2 s", ["2 seconds"]],
    ['say "${+(30 deg)}"', ["30°"]],
    ['say "${-+-1}"', ["1"]],
    ['say "${+(1 calendar day) == 1 calendar day}"', ["true"]],
  ] as const) {
    const result = candidate(`${source}\nexit\n`);
    assert.deepEqual(sited(result), [], source);
    assert.deepEqual(runWith(result.plan!, null).says, says, source);
  }
});

test("a unary + of a known operand of another kind answers as a unary - does there", () => {
  for (const operand of ['"a"', "true", "[1]", "null"]) {
    const answer = (sign: string) =>
      insideSlice(() => {
        const { plan, diagnostics } = candidate(`let v = ${sign}${operand}\nexit\n`);
        return {
          plan: plan !== null,
          diagnostics: diagnostics.map((d) => `${d.severity} ${d.code}`),
        };
      });
    const plus = answer("+");
    assert.ok(plus === null || !plus.plan, operand);
    assert.deepEqual(plus, answer("-"), operand);
  }
});

test("a unary + of an unsettled operand warns at it as a unary - does and is checked when it runs, also in a chain", () => {
  const angle = { kind: "angle", degrees: 30 } as const;
  for (const [source, runs] of [
    [
      `say "\${+${UNSETTLED}}"`,
      [
        [2, ["2"]],
        [angle, ["30°"]],
      ],
    ],
    [`say "\${+-+${UNSETTLED}}"`, [[2, ["-2"]]]],
    [`let v: number = +${UNSETTLED}\nsay "\${v}"`, [[2.5, ["2.5"]]]],
  ] as const) {
    const text = `${source}\nexit\n`;
    const result = candidate(text);
    const minus = candidate(text.replaceAll("+", "-"));
    assert.ok(sited(result).includes(`warning TSV043@${text.indexOf(UNSETTLED)}`), source);
    assert.deepEqual(sited(result), sited(minus), source);
    for (const [fits, says] of runs)
      assert.deepEqual(runWith(result.plan!, fits).says, says, source);
    const stops = runWith(result.plan!, "a").failure;
    assert.notEqual(stops, null, source);
    assert.equal(stops, runWith(minus.plan!, "a").failure, source);
  }
});
