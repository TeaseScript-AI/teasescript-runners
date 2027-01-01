import assert from "node:assert/strict";
import test from "node:test";
import { Project, ts } from "ts-morph";

import { planKindDiagnostics } from "./check-plan-kinds.mjs";

const MODEL = `
interface Call { readonly kind: "call"; readonly callee: ExpressionPlan }
interface Name { readonly kind: "name"; readonly name: string }
type Unit = { readonly value: ExpressionPlan } & { readonly kind: "unit" };
export type ExpressionPlan = Call | Name | Unit;
export type Instruction =
  | { readonly kind: "say"; readonly shown: ExpressionPlan | null }
  | { readonly kind: "exit" };
`;
const FACTS = `
export type ProgramSite = { readonly span: number } & (
  | { readonly kind: "exit" | "end" }
  | { readonly kind: "lock"; readonly call: number }
);
`;

/** What the check says of the function body `body`, of an expression, a name or a unit, an instruction and a site. */
function found(body) {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { strict: true, target: ts.ScriptTarget.ES2023 },
  });
  project.createSourceFile("/repo/src/plan/model.ts", MODEL);
  project.createSourceFile("/repo/src/plan/program-facts.ts", FACTS);
  project.createSourceFile(
    "/repo/src/runtime/read.ts",
    `import type { ExpressionPlan, Instruction } from "../plan/model.js"; import type { ProgramSite } from "../plan/program-facts.js";
export function read<T extends ExpressionPlan>(
  expression: ExpressionPlan, narrow: Exclude<ExpressionPlan, { kind: "call" }>, own: T, instruction: Instruction, site: ProgramSite | undefined,
): unknown {
${body}
}`,
  );
  const program = project.getProgram().compilerObject;
  const errors = program
    .getSemanticDiagnostics(program.getSourceFile("/repo/src/runtime/read.ts"))
    .map(({ messageText }) => messageText);
  assert.deepEqual(errors, [], "the example type-checks");
  return planKindDiagnostics(program, "/repo", ["src/runtime/read.ts"]).map(
    ({ line, message }) => `${line - 4}: ${message.slice(0, message.indexOf(":"))}`,
  );
}

const READ = "Nothing here fails once the plan has a new kind of expression";

test("a switch that names every kind of its type passes, and so does a kind written", () => {
  assert.deepEqual(
    found(
      `switch (expression.kind) { case "call": return 1; case "name": case "unit": return 2; }`,
    ),
    [],
  );
  assert.deepEqual(
    found(`switch (own.kind) { case "call": return 1; case "name": case "unit": return 2; }`),
    [],
  );
  assert.deepEqual(
    found(
      `const UNIT = "unit"; switch (narrow.kind) { case ("name"): return 1; case UNIT: return 2; }`,
    ),
    [],
  );
  assert.deepEqual(
    found(
      `const copy: { kind: "name"; name: string } = { ...own, kind: "name", name: "" }; copy.kind = "name"; return copy;`,
    ),
    [],
  );
});

test("a switch that a new kind passes through is refused", () => {
  assert.deepEqual(found(`switch (expression.kind) { case "call": return 1; }`), [
    "1: This `switch` has no case for `name`, `unit`",
  ]);
  assert.deepEqual(
    found(
      `switch (expression.kind) { case "call": case "name": case "unit": return 1; default: return 2; }`,
    ),
    ["1: This `default` takes a new kind of expression without a word"],
  );
  assert.deepEqual(
    found(`const either = narrow.kind;
switch (narrow.kind) { case either: return 1; case "unit": return 2; }`).slice(1),
    ["2: This `switch` has no case for `name`"],
  );
  assert.deepEqual(
    found(`const wide = expression as ExpressionPlan | { readonly kind: string };
switch (wide.kind) { case "call": return 1; }`),
    [`2: ${READ}`],
  );
});

for (const [how, body] of [
  ["compared", `return expression.kind === "call";`],
  [
    "compared where the expression may be absent",
    `return instruction.kind === "say" && instruction.shown?.kind === "call";`,
  ],
  ["compared on a narrower type, the literal first", `return "name" != narrow.kind;`],
  [
    "compared on an expression with more fields",
    `const unit = narrow as Extract<ExpressionPlan, { kind: "unit" }> & { readonly at: number }; return unit.kind === "unit";`,
  ],
  ["taken into a variable", `const kind = expression.kind; return kind;`],
  ["destructured from a type parameter", `const { kind } = own; return kind;`],
  [
    "destructured by a constant",
    `const KEY = "kind"; const { [KEY]: tag } = expression; return tag;`,
  ],
  ["read by its name in brackets", `return ["call"].includes(expression["kind"]);`],
  [
    "read by a key of any expression",
    `return (<K extends keyof ExpressionPlan>(key: K) => expression[key])("kind");`,
  ],
])
  test(`a kind ${how} is refused`, () => {
    assert.deepEqual(found(body), [`1: ${READ}`]);
  });

test("an instruction's kind passes where every other kind throws at once, an expression's does not", () => {
  for (const body of [
    `if (site?.kind !== "lock" || site.call !== 1) throw new Error("no lock"); return site.call;`,
    `if (site === undefined || (instruction.kind === "say" && site.kind !== "exit")) { throw new Error("no exit"); } return site;`,
    `switch (site?.kind) { case "lock": return site.call; case "exit": return 0; default: throw new Error("neither"); }`,
  ])
    assert.deepEqual(found(body), [], body);
  assert.deepEqual(found(`if (expression.kind !== "call") throw new Error("no call"); return 1;`), [
    `1: ${READ}`,
  ]);
  assert.deepEqual(
    found(`switch (narrow.kind) { case "name": return 1; default: throw new Error("another"); }`),
    ["1: This `default` takes a new kind of expression without a word"],
  );
});

const SITE = "Nothing here fails once the plan has a new kind of instruction";
for (const [how, body, said = SITE] of [
  ["compared", `return site?.kind === "lock";`],
  ["let go on", `if (site?.kind !== "lock") return null; return site.call;`],
  ["named to throw", `if (site?.kind === "exit") throw new Error("exit"); return 1;`],
  [
    "asked before something else that decides",
    `if (site?.kind !== "lock" && expression !== narrow) throw new Error("no lock"); return 1;`,
  ],
  [
    "thrown for later",
    `if (site?.kind !== "lock") { console.log(1); throw new Error("no lock"); } return 1;`,
  ],
  [
    "taken by a default that goes on",
    `switch (site?.kind) { case "lock": return 1; default: return 2; }`,
    "This `default` takes a new kind of instruction without a word",
  ],
])
  test(`an instruction's kind ${how} is refused`, () => {
    assert.deepEqual(found(body), [`1: ${said}`]);
  });
