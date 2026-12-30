import assert from "node:assert/strict";
import test from "node:test";

import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { generatedTableFault } from "../../src/plan/generated-table.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { loadBuild } from "../../src/runtime/chain/build.js";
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

test("the plan and the table give each name its lasting ID, which a rename leaves", () => {
  const expected = ["level~w5n3c", "praise~a7k2p", "score~k3x9m", "vera~h2v7d"];
  const plan = compileValidPlan(SOURCE);
  assert.deepEqual(named(plan).toSorted(), expected);
  assert.deepEqual(named(tableOf(plan)).toSorted(), expected);
  const renamed = compileValidPlan(SOURCE.replaceAll("score", "points"));
  assert.ok(named(tableOf(renamed)).includes("points~k3x9m"));
});

test("a play refuses a table with a lasting ID by its version, and one that hides it by its form", () => {
  const program = () => assert.fail("a refused table's program is not called");
  const plan = compileValidPlan(SOURCE);
  const table = tableOf(plan);
  assert.throws(() => loadBuild(plan, table, program), {
    name: "GeneratedBuildRefused",
    message: /^This Tease gives names a lasting ID/u,
  });
  assert.equal(generatedTableFault(table), null);
  const wanted = " must have the version for the lasting IDs in it";
  assert.equal(generatedTableFault({ ...table, version: 4 }), wanted);
  const plain = tableOf(compileValidPlan(SOURCE.replaceAll(/~[0-9a-z]{5}/gu, "")));
  assert.equal(plain.version, 4);
  assert.equal(generatedTableFault({ ...plain, version: 5 }), wanted);
});

test("plan validation refuses a lasting ID of another form", () => {
  const plan = compileValidPlan(SOURCE);
  const [praise] = plan.functions;
  const functions = [{ ...praise, lastingId: "A7K2P" }];
  const result = validateInstructionPlan({ ...plan, functions });
  assert.ok(!result.valid);
  assert.deepEqual(
    result.errors.map(({ path }) => path),
    ["$.functions[0].lastingId"],
  );
});
