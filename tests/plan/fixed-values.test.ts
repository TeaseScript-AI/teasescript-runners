import assert from "node:assert/strict";
import test from "node:test";

import { compileProject } from "../../src/index.js";
import type { ExpressionPlan, InstructionPlan } from "../../src/plan/model.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";

// The plan's fixed values (`InstructionPlan.fixed`): an enum's data, each entry's once however many uses it has (#9514).

function planOf(...lines: string[]): InstructionPlan {
  const { plan, diagnostics } = compileProject([
    { path: "main.tease", source: [...lines, "exit"].join("\n") },
  ]);
  assert.deepEqual(diagnostics, []);
  return plan!;
}

const ENUM = "enum E { a { n: 1 }, b { n: 2 }, c { n: 3 } }";

test("the data of an entry stands in the plan once, at its first use, and not at all without one", () => {
  const data = (...lines: string[]) =>
    planOf(ENUM, ...lines).fixed.map(({ value }) =>
      value.kind === "object" ? value.properties.map((each) => each.value.kind) : value.kind,
    );
  assert.deepEqual(data(), []);
  assert.deepEqual(data('say "${E.b.n} ${E.b.n}"', 'say "${E.b.n + E.a.n}"'), [
    ["literal"],
    ["literal"],
  ]);
  // The whole refers to each entry's, the one used before it included, and a second whole to the first.
  assert.deepEqual(data('say "${E.c.n}"', "let m = E.toObject()", "let o = E.toObject()"), [
    ["literal"],
    ["literal"],
    ["literal"],
    ["fixed", "fixed", "fixed"],
  ]);
});

test("a fixed value reads nothing, leads back to nothing, and is used", () => {
  const plan = planOf(ENUM, "let m = E.toObject()");
  assert.equal(validateInstructionPlan(plan).valid, true);
  const { span } = plan.fixed[0]!.value;
  const with0 = (value: ExpressionPlan) => [{ file: 0, value }, ...plan.fixed.slice(1)];
  const name: ExpressionPlan = { kind: "identifier", name: "m", span };
  const text = { kind: "literal", value: "k", span } as const;
  const { fixed: _left, ...without } = plan;
  for (const [fixed, path] of [
    [undefined, "$.fixed"],
    [[{ value: name }], "$.fixed[0]"],
    [[{ ...plan.fixed[0], file: 1 }, ...plan.fixed.slice(1)], "$.fixed[0]"],
    [with0({ kind: "fixed", index: -1, span }), "$.fixed[0].value.index"],
    // itself, and one behind it
    [with0({ kind: "fixed", index: 0, span }), "$.fixed[0]"],
    [with0({ kind: "fixed", index: 3, span }), "$.fixed[0]"],
    [with0(name), "$.fixed[0]"],
    [with0({ kind: "storageLoad", key: text, default: null, type: null, span }), "$.fixed[0]"],
    [with0({ kind: "property", object: text, name: "random()", span }), "$.fixed[0]"],
    [
      with0({
        kind: "call",
        callee: { kind: "identifier", name: "randomInteger", span },
        arguments: [],
        span,
      }),
      "$.fixed[0]",
    ],
    [[...plan.fixed, { file: 0, value: text }], "$.fixed[4]"],
    [plan.fixed.slice(0, 3), "$.instructions[0]"],
  ] as const)
    assert.deepEqual(
      validateInstructionPlan({ ...without, ...(fixed === undefined ? {} : { fixed }) }).errors.map(
        (error) => [error.code, error.path],
      )[0],
      ["TSC002", path],
    );
});
