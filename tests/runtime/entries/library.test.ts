import assert from "node:assert/strict";
import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import type { InstructionPlan, PlanSourceLocation } from "../../../src/plan/model.js";
import { copySpan } from "../../../src/plan/source-location.js";
import { loadBuild } from "../../../src/runtime/chain/build.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";
import { EXIT } from "../../../src/runtime/entries/library.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import { toCanonical } from "../../../src/runtime/native/values/codec.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileProject } from "../../../src/compiler.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { directState } from "../../helpers/expected-play/direct-state.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";
import {
  compareModule,
  ending,
  first,
  host,
  HOST,
  internalFault,
  moduleDiffers,
  named,
  playCompiled,
  program,
} from "./hand-written.js";

// Hand-written generated code for these programs (`hand-written.ts`) covers the instructions each program reaches,
// played and checked against their expected rows; the entries no valid plan reaches a failure of are called directly.

const test = expectedTest(import.meta.url);

test("exit ends the session as today's does, and returns the one exit object", async () => {
  const { plan, table } = program("exit");
  const place = table.place(first(plan, "exit").index);
  assert.equal(
    ending(await compareModule(plan, table, `return rt.exit(null, ${place});`)),
    "halted",
  );
  assert.ok(Object.isFrozen(EXIT));
});

test("an exit at another span differs (clause 3: a place names its span)", async () => {
  const { plan, table } = program("let x = 1\nexit");
  const exit = first(plan, "exit").index;
  const twin = await compareModule(plan, table, `return rt.exit(null, ${table.place(exit)});`);
  const elsewhere: PlanSourceLocation = plan.instructions[0]!.span;
  const place = table.place(exit, elsewhere);
  const body = `return rt.exit(null, ${place});`;
  assert.ok(await moduleDiffers(plan, table, body, [], { seed: 7 }, twin, "operations.0.events"));
});

/** The `let` of `name`, as generated code reads the global it holds and checks it, then exits; `warnings`, its compile's. */
function checkedRead(
  source: string,
  name: string,
  warnings: readonly string[],
): (hostValue?: SerializableRuntimeValue) => Promise<string> {
  const { plan, table } = program(source, undefined, warnings);
  const { index, instruction: declaration } = first(
    plan,
    "declareBinding",
    (instruction) => instruction.name === name,
  );
  const read = table.place(index, declaration.value.span);
  const exit = table.place(first(plan, "exit").index);
  const body = [
    `const value = rt.global(K[0], ${read});`,
    declaration.typeCheck === undefined ? "" : `rt.typeCheck(K[1], ${read}, value);`,
    `return rt.exit(null, ${exit});`,
  ].join(" ");
  const constants = [{ name: "hostValue" }, declaration.typeCheck ?? null];
  return async (hostValue) =>
    ending(await compareModule(plan, table, body, constants, host(hostValue)));
}

test("a global is read and checked as today: a value of its type, another, and one the host did not supply", async () => {
  const run = checkedRead("let y: integer = hostValue\nexit", "y", ["TSV041"]);
  assert.equal(await run(3), "halted");
  assert.equal(await run("three"), "failed");
  assert.equal(await run(undefined), "failed");
});

/**
 * A program whose `let`s generated code declares in order, each first through `declare` and then with its value read
 * from the global `hostValue` and checked; nothing is stored, so the rows' root variables hold none of them (a play
 * the body binds no variable of, listed with the not-modelled plays).
 */
function declared(
  source: string,
  fresh: FreshRuntimeOptions,
  warnings: readonly string[] = [],
): Promise<string> {
  const { plan, table } = program(source, undefined, warnings);
  const constants: unknown[] = [];
  const body: string[] = [];
  plan.instructions.forEach((instruction, index) => {
    if (instruction.kind !== "declareBinding") return;
    const read = table.place(index, instruction.value.span);
    body.push(
      `rt.declare(K[${constants.push({ name: instruction.name }) - 1}], ${table.place(index)});`,
    );
    if (instruction.value.kind !== "identifier") return;
    body.push(
      `const v${index} = rt.global(K[${constants.push({ name: "hostValue" }) - 1}], ${read});`,
    );
    if (instruction.typeCheck !== undefined)
      body.push(
        `rt.typeCheck(K[${constants.push(instruction.typeCheck) - 1}], ${read}, v${index});`,
      );
  });
  body.push(`return rt.exit(null, ${table.place(first(plan, "exit").index)});`);
  return compareModule(plan, table, body.join(" "), constants, fresh).then(ending);
}

test("a let of a name the host's globals hold fails as today, before its value, at the first or a later one", async () => {
  const collides = { seed: 7, globals: { x: 0, hostValue: 3 } };
  assert.equal(await declared("let x = hostValue\nexit", collides), "failed");
  assert.equal(await declared("let a = 1\nlet x = hostValue\nexit", collides), "failed");
  // Today's TSR001 comes before the value's TSR058 and TSR006.
  assert.equal(
    await declared(
      "let x: integer = hostValue\nexit",
      { seed: 7, globals: { x: 0, hostValue: "three" } },
      ["TSV041"],
    ),
    "failed",
  );
  assert.equal(await declared("let x = hostValue\nexit", { seed: 7, globals: { x: 0 } }), "failed");
  assert.equal(await declared("let a = 1\nlet x = hostValue\nexit", host(3)), "halted");
});

test("declare's fault is today's TSR001 at the declaration, and leaves the state and events as they were", () => {
  const plan = compileValidPlan("let x = 1\nexit", HOST);
  const span = plan.instructions[0]!.span;
  const { rt, state } = directState(plan, { fresh: { seed: 7, globals: { x: 0, hostValue: 3 } } });
  const { snapshot, events, globals } = state;
  const before = JSON.stringify(snapshot);
  rt.declare({ name: "y" }, 0);
  assert.throws(
    () => rt.declare({ name: "x" }, 0),
    (error) =>
      error instanceof RuntimeFault &&
      error.code === "TSR001" &&
      error.message === internalFault("The plan declares variable 'x' twice in the same scope.") &&
      JSON.stringify(error.span) === JSON.stringify(copySpan(span)) &&
      error.place === 0,
  );
  assert.equal(JSON.stringify(snapshot), before);
  assert.deepEqual(events, []);
  assert.equal(globals.size, 2);
});

test("a condition that is no boolean fails as today, its label and fix in the message", async () => {
  const { plan, table } = program("if hostValue {\n  exit\n}\nexit", undefined, ["TSV043"]);
  const { index, instruction } = first(plan, "jumpIfFalse");
  const read = table.place(index, instruction.condition.span);
  const body = [
    `const value = rt.global(K[0], ${read});`,
    `if (typeof value !== "boolean") rt.notBoolean(K[1], ${read}, value);`,
    `return rt.exit(null, ${table.place(first(plan, "exit").index)});`,
  ].join(" ");
  const constants = [{ name: "hostValue" }, { rule: "condition", label: "hostValue" }];
  const values: SerializableRuntimeValue[] = [3, "yes", null, { kind: "list", items: [] }];
  for (const hostValue of values)
    assert.equal(
      ending(await compareModule(plan, table, body, constants, host(hostValue))),
      "failed",
      JSON.stringify(hostValue),
    );
});

test("an and's operand that is no boolean fails as today, by the operator's rule", async () => {
  const { plan, table } = program("let z = hostValue and true\nexit", undefined, ["TSV043"]);
  const { index, instruction } = first(plan, "declareBinding");
  assert.equal(instruction.value.kind, "binary");
  const operand = instruction.value.kind === "binary" ? instruction.value.left : instruction.value;
  const read = table.place(index, operand.span);
  const body = [
    `const value = rt.global(K[0], ${read});`,
    `if (typeof value !== "boolean") rt.notBoolean(K[1], ${read}, value);`,
    `return rt.exit(null, ${table.place(first(plan, "exit").index)});`,
  ].join(" ");
  const constants = (rule: string) => [{ name: "hostValue" }, { rule, label: "hostValue" }];
  const and = await compareModule(plan, table, body, constants("and"), host(3));
  assert.equal(ending(and), "failed");
  assert.ok(
    await moduleDiffers(
      plan,
      table,
      body,
      constants("or"),
      host(3),
      and,
      "operations.0.state.failure",
    ),
  );
});

test("notBoolean words each rule its key names as the interpreter did", () => {
  const { rt } = directState(compileValidPlan("exit"));
  const rules = [
    ["condition", "A condition must be true or false (boolean)"],
    ["and", "'and' needs true or false (boolean) values"],
    ["or", "'or' needs true or false (boolean) values"],
    ["logical", "'and' and 'or' need true or false (boolean) values"],
  ] as const;
  for (const [rule, text] of rules)
    assert.throws(
      () => rt.notBoolean({ rule, label: "v" }, 0, 5),
      (error) =>
        error instanceof RuntimeFault &&
        error.code === "TSR026" &&
        error.message === `${text}, but 'v' is 5. Compare it instead, such as 'v > 0'.` &&
        error.place === 0,
      rule,
    );
});

test("an index read refuses a handle its receiver does not say, and a receiver by reference without one", () => {
  const { rt } = directState(compileValidPlan("exit"));
  const facts = { place: 0, label: "xs", name: "xs", literal: false };
  const list = [1];
  const handle = rt.prepareValue({ last: true, keepsRoot: false }, 0, list);
  const defect = /passes its handle, and only such a receiver/;
  for (const [object, given] of [
    [facts, handle],
    ["reference", undefined],
  ] as const) {
    assert.throws(() => rt.receiver({ object, index: facts }, 0, list, given), defect);
    assert.throws(() => rt.index({ object, index: facts }, 0, list, 0, given), defect);
  }
  assert.equal(rt.index({ object: "reference", index: facts }, 0, list, 0, handle), 1);
});

/** A project of `main.tease`, which exits, and `other.tease`, and the index of `other.tease`'s first instruction. */
function twoFiles(): { plan: InstructionPlan; table: ProgramTable; other: number } {
  const result = compileProject(
    [
      { path: "main.tease", source: "exit" },
      { path: "other.tease", source: "exit" },
    ],
    HOST,
  );
  const plan = result.plan;
  assert.ok(plan, JSON.stringify(result.diagnostics));
  const other = plan.files.findIndex((file) => file.path === "other.tease");
  return {
    plan,
    table: new ProgramTable(plan, validatedPlanSha256(plan)),
    other: plan.files[other]!.startInstruction,
  };
}

test("the build load refuses a table's place that names no instruction or file of the plan, or another file than its instruction's", () => {
  const { plan, table } = twoFiles();
  const exit = table.place(first(plan, "exit").index);
  const rows = table.table();
  const other = plan.files.findIndex((entry) => entry.path === "other.tease");
  const withPlace = (change: { readonly file?: number; readonly instruction?: number }) => ({
    ...rows,
    places: rows.places.map((place, index) => (index === exit ? { ...place, ...change } : place)),
  });
  const program = () => ({ files: [], functions: {} });
  for (const [change, message] of [
    [
      { instruction: plan.instructions.length },
      "A generated table's place must name an instruction and a file of the plan.",
    ],
    [
      { file: plan.files.length },
      "A generated table's place must name an instruction and a file of the plan.",
    ],
    [{ file: other }, "A generated table's place must name the file its instruction is in."],
  ] as const)
    assert.throws(
      () => loadBuild(plan, withPlace(change), program),
      (error: unknown) => error instanceof TypeError && error.message === message,
      JSON.stringify(change),
    );
});

test("the library keeps its identities: the exit object, a global itself, a checked value itself, a copy apart", () => {
  const plan = compileValidPlan("let y: integer[][] = hostValue\nexit", HOST, [
    "TSV041",
    "TSV041",
    "TSV041",
  ]);
  const fresh = host({ kind: "list", items: [{ kind: "list", items: [1] }] });
  const { rt, state } = directState(plan, { fresh });
  const { globals } = state;
  const value = rt.global({ name: "hostValue" }, 0);
  assert.equal(value, globals.get("hostValue"));
  assert.equal(rt.global({ name: "hostValue" }, 0), value);
  const check = first(plan, "declareBinding").instruction.typeCheck;
  assert.ok(check !== undefined);
  assert.ok(rt.typeCheck(check, 0, value) === value);
  const copy = rt.copy(value);
  const inner = Array.isArray(copy) ? copy[0] : undefined;
  assert.ok(Array.isArray(copy) && Array.isArray(inner) && copy !== value);
  inner.push(2);
  assert.deepEqual(toCanonical(value), { kind: "list", items: [{ kind: "list", items: [1] }] });
  assert.ok(rt.EXIT === EXIT && Object.isFrozen(EXIT));
  assert.ok(rt.exit(null, 0) === EXIT);
});

test("an exit-only program the stage's generator writes matches today's", async () => {
  const plan = named(compileValidPlan("exit"), "exit");
  assert.equal(ending(await playCompiled(plan, ["exit"], { seed: 7 })), "halted");
});
