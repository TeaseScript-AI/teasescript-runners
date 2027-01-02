import assert from "node:assert/strict";
import test from "node:test";

import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import {
  GENERATED_TABLE_VERSION,
  generatedTableFault,
  LASTING_ID_TABLE_VERSION,
} from "../../src/plan/generated-table.js";
import { compileProject } from "../../src/index.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { loadBuild } from "../../src/runtime/chain/build.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import type { MalformedTable } from "../helpers/malformed-table.js";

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

test("a play refuses a table with a lasting ID by its version, and one that hides it by its form", () => {
  const program = () => assert.fail("a refused table's program is not called");
  const table = tableOf(PLAN);
  assert.throws(() => loadBuild(table, program), {
    name: "GeneratedBuildRefused",
    message: /^This Tease has lasting IDs/u,
  });
  assert.equal(generatedTableFault(table), null);
  const wanted = " must have the version for the lasting IDs in it";
  assert.equal(
    generatedTableFault({ ...table, version: GENERATED_TABLE_VERSION } satisfies MalformedTable),
    wanted,
  );
  const plain = tableOf(compileValidPlan(SOURCE.replaceAll(/~[0-9a-z]{5}/gu, "")));
  assert.equal(plain.version, GENERATED_TABLE_VERSION);
  assert.equal(
    generatedTableFault({ ...plain, version: LASTING_ID_TABLE_VERSION } satisfies MalformedTable),
    wanted,
  );
});

test("a table has the lasting IDs of files and pictures, and a play takes it", () => {
  const files = [
    { path: "main.tease", source: 'call "a.tease"\nexit' },
    { path: "a~9c2ex.tease", source: "end" },
  ];
  const images = [{ path: "b~m4q8t.jpg", keywords: [] }];
  const table = tableOf(compileProject(files, { images }).plan!);
  assert.equal(table.version, GENERATED_TABLE_VERSION);
  const { facts } = loadBuild(table, () => ({ files: [], functions: {} }));
  assert.deepEqual(
    [...facts.files, ...facts.images].map(({ path, lastingId }) => [path, lastingId]),
    [
      ["main.tease", undefined],
      ["a.tease", "9c2ex"],
      ["b.jpg", "m4q8t"],
    ],
  );
});

test("plan validation refuses a lasting ID of another form", () => {
  const wrong = <Owner>(owner: Owner) => [{ ...owner, lastingId: "A7K2P" }];
  const tags = wrong({ name: "bedroom", value: null });
  const result = validateInstructionPlan({
    ...PLAN,
    files: wrong({ ...PLAN.files[0], tags }),
    images: wrong({ path: "a.jpg", tags }),
    functions: wrong(PLAN.functions[0]),
  });
  assert.ok(!result.valid);
  assert.deepEqual(result.errors.map(({ path }) => path).toSorted(), [
    "$.files[0].lastingId",
    "$.files[0].tags",
    "$.functions[0].lastingId",
    "$.images[0].lastingId",
    "$.images[0].tags[0]",
  ]);
  const { plan } = compileProject([
    { path: "main.tease", source: 'say findImages(where: "a~a7k2p" or "b~q4r8s" > 1)\nexit\n' },
  ]);
  for (const id of ["a7k2p", "q4r8s"]) {
    const text = JSON.stringify(plan).replace(`"${id}"`, '"A7K2P"');
    const { errors } = validateInstructionPlan(JSON.parse(text));
    assert.equal(errors[0]?.message, "Invalid tag query step.", id);
  }
});
