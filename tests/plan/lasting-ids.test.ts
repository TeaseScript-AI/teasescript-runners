import assert from "node:assert/strict";
import test from "node:test";

import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { generatedTableFault } from "../../src/plan/generated-table.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";

// A name's lasting ID on its way from the source to the generated table (V30 §14).

const SOURCE = `global level~w5n3c = 1
speaker vera~h2v7d {
  alias: "Vera"
}
let score~k3x9m = level
function praise~a7k2p { say as vera "\${score}" }
praise()
exit
`;

/** Each name with a lasting ID, wherever it stands in `value`. */
function named(value: unknown): readonly string[] {
  if (typeof value !== "object" || value === null) return [];
  // EVIDENCE: definition: in a plan and in its table, both fields are texts wherever they stand.
  const { name, lastingId } = value as { readonly name?: string; readonly lastingId?: string };
  return [
    ...(lastingId === undefined ? [] : [`${name}~${lastingId}`]),
    ...Object.values(value).flatMap(named),
  ];
}

const tableOf = (plan: InstructionPlan) => generateJavaScript(plan).table;
const PLAN = compileValidPlan(SOURCE);

test("the plan and the table give each name its lasting ID, which a rename leaves", () => {
  const expected = ["level~w5n3c", "praise~a7k2p", "score~k3x9m", "vera~h2v7d"];
  assert.deepEqual(named(PLAN).toSorted(), expected);
  assert.deepEqual(named(tableOf(PLAN)).toSorted(), expected);
  const renamed = compileValidPlan(SOURCE.replaceAll("score", "points"));
  assert.ok(named(tableOf(renamed)).includes("points~k3x9m"));
});

test("a plan and a table give no two keys one lasting ID and list each key once, in order", () => {
  const table = tableOf(PLAN);
  const whole = { name: "dish.", lastingId: "k3x9m" };
  const family = { name: "dish.", lastingId: "m4q8t", family: true };
  const order = "[1] must follow the one before it in name order, a whole key before a family";
  for (const [keys, fault] of [
    [[whole, family], null],
    [[family, whole], order],
    [[whole, { ...family, name: "a" }], order],
    [[whole, { ...whole, lastingId: "m4q8t" }], order],
    [
      [
        { ...whole, name: "a" },
        { ...family, lastingId: "k3x9m" },
      ],
      " must give each key a lasting ID of its own",
    ],
    [[{ ...family, name: "" }], "[0].name must have a sign"],
    [[{ ...whole, lastingId: "K3X9M" }], "[0].lastingId must be a lasting ID"],
  ] as const) {
    assert.equal(
      generatedTableFault({ ...table, facts: { ...table.facts, keys } }),
      fault && `.facts.keys${fault}`,
    );
    const { errors } = validateInstructionPlan({ ...PLAN, keys });
    assert.deepEqual(
      errors.map(({ message }) => message),
      fault === null ? [] : [`Plan keys${fault}.`],
    );
  }
});

test("plan validation refuses a lasting ID of another form", () => {
  const [praise] = PLAN.functions;
  const functions = [{ ...praise, lastingId: "A7K2P" }];
  const result = validateInstructionPlan({ ...PLAN, functions });
  assert.ok(!result.valid);
  assert.deepEqual(
    result.errors.map(({ path }) => path),
    ["$.functions[0].lastingId"],
  );
});
