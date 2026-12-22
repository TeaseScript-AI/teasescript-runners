import assert from "node:assert/strict";
import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import type { Instruction, InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { expectedTest, type ExpectedTrace } from "../../helpers/expected-play/expected-play.js";
import { fallThroughLastExit } from "../../helpers/generated-play/exit-fall-through.js";
import { moduleDiffers, moduleText, named, playModule } from "./hand-written.js";

// `end` reached with no file call waiting, generated code written by hand in the stage's module shape, played and
// checked against its expected row, which fails with `TSR066` at the `end`: the row holds the fault's code, message and span. A
// plan from source reaches no such `end` (`TSV052`, `TSV070`), so each plan is a compiled one changed: its last `exit`
// falls through to `main.tease`'s closing `end` (`fallThroughLastExit`), or an inner `exit` becomes an `end`.

const HOST = { globals: ["hostValue"] };

const test = expectedTest(import.meta.url);

/** The play of `body` against `plan`, checked against its row, and its negative against a twin. */
function played(
  plan: InstructionPlan,
  body: (table: ProgramTable) => string,
  constants: readonly unknown[] | ((table: ProgramTable) => readonly unknown[]) = [],
  hostValue?: SerializableRuntimeValue,
): {
  readonly play: () => Promise<ExpectedTrace>;
  readonly differs: (twin: ExpectedTrace) => Promise<boolean>;
} {
  const table = new ProgramTable(plan, validatedPlanSha256(plan));
  const code = body(table);
  const pool = typeof constants === "function" ? constants(table) : constants;
  const fresh = { seed: 7, globals: hostValue === undefined ? {} : { hostValue } };
  return {
    play: () => playModule(plan, table, moduleText(code, pool), fresh),
    differs: (twin) =>
      moduleDiffers(plan, table, code, pool, fresh, twin, "operations.0.state.failure"),
  };
}

/** How the play of `body` against `plan` ended: `halted` or `failed`. */
async function ending(...args: Parameters<typeof played>): Promise<string> {
  return (await played(...args).play()).ending;
}

/** The index of the `index`-th instruction of `kind` (0 the first, -1 the last). */
function nth(plan: InstructionPlan, kind: Instruction["kind"], index: number): number {
  const found = plan.instructions.flatMap((instruction, at) =>
    instruction.kind === kind ? [at] : [],
  );
  const at = found.at(index);
  assert.ok(at !== undefined, `the plan has no such '${kind}'`);
  return at;
}

/** `plan` with the `exit` at `index` an `end` at the exit's span. */
function exitAsEnd(plan: InstructionPlan, index: number): InstructionPlan {
  const exit = plan.instructions[index]!;
  assert.equal(exit.kind, "exit");
  const changed: InstructionPlan = {
    ...plan,
    instructions: plan.instructions.map((each, at) =>
      at === index ? { kind: "end", span: exit.span } : each,
    ),
  };
  assert.equal(validateInstructionPlan(changed).valid, true);
  return changed;
}

/** `main.tease`'s closing `end`. */
function closingEnd(plan: InstructionPlan): number {
  return plan.files[0]!.rootEndInstruction - 1;
}

test("a script that runs past its last statement fails at main's closing end as today's (TSR066)", async () => {
  const plan = named(fallThroughLastExit(compileValidPlan("exit")), "exit (falls through)");
  assert.equal(
    await ending(plan, (table) => `return rt.end(null, ${table.place(closingEnd(plan))});`),
    "failed",
  );
});

test("an end after a say fails after the say's message, as today's", async () => {
  const plan = named(
    fallThroughLastExit(compileValidPlan('say "Kneel", instant\nexit')),
    'say "Kneel", instant\nexit (falls through)',
  );
  const index = nth(plan, "say", 0);
  const say = plan.instructions[index]!;
  assert.ok(say.kind === "say");
  const body = (table: ProgramTable) =>
    [
      `rt.say(K[0], ${table.place(index)}, () => "Kneel");`,
      `return rt.end(null, ${table.place(closingEnd(plan))});`,
    ].join(" ");
  const constants = (table: ProgramTable) => [
    {
      selective: true,
      pacing: "instant",
      skipPolicy: say.skipPolicy,
      literal: true,
      text: table.place(index, say.value.span),
      speaker: null,
      prepared: false,
      presentation: false,
      preparedText: false,
    },
  ];
  assert.equal(await ending(plan, body, constants), "failed");
});

/** The condition `hostValue` of the instruction at `index`, read and checked as generated code does: `value`. */
function condition(table: ProgramTable, plan: InstructionPlan, index: number): string {
  const instruction = plan.instructions[index]!;
  const span =
    instruction.kind === "jumpIfFalse" || instruction.kind === "loopStart"
      ? instruction.kind === "jumpIfFalse"
        ? instruction.condition.span
        : instruction.expression.span
      : instruction.span;
  const read = table.place(index, span);
  return [
    `const value = rt.global(K[0], ${read});`,
    `if (typeof value !== "boolean") rt.notBoolean(K[1], ${read}, value);`,
  ].join(" ");
}

const CONDITION = [{ name: "hostValue" }, { rule: "condition", label: "hostValue" }];

test("an end in a branch fails at its own span, and the closing end after the branch at its own", async () => {
  const source = "if hostValue {\n  exit\n}\nexit";
  const compiled = compileValidPlan(source, HOST, ["TSV043"]);
  const plan = named(
    fallThroughLastExit(exitAsEnd(compiled, nth(compiled, "exit", 0))),
    `${source} (its first exit an end, falls through)`,
  );
  const body = (table: ProgramTable) =>
    [
      condition(table, plan, nth(plan, "jumpIfFalse", 0)),
      `if (value) { return rt.end(null, ${table.place(nth(plan, "end", 0))}); }`,
      `return rt.end(null, ${table.place(closingEnd(plan))});`,
    ].join(" ");
  const traces: ExpectedTrace[] = [];
  for (const hostValue of [true, false]) {
    const trace = await played(plan, body, CONDITION, hostValue).play();
    assert.equal(trace.ending, "failed", String(hostValue));
    traces.push(trace);
  }
  // Each end's place names its own span: the two swapped differ.
  const swapped = (table: ProgramTable) =>
    [
      condition(table, plan, nth(plan, "jumpIfFalse", 0)),
      `if (value) { return rt.end(null, ${table.place(closingEnd(plan))}); }`,
      `return rt.end(null, ${table.place(nth(plan, "end", 0))});`,
    ].join(" ");
  assert.ok(await played(plan, swapped, CONDITION, true).differs(traces[0]!));
});

test("an end in a loop fails in its first round, and the closing end after the loop at its own span", async () => {
  const source = "while hostValue {\n  exit\n}\nexit";
  const compiled = compileValidPlan(source, HOST, ["TSV043"]);
  const plan = named(
    fallThroughLastExit(exitAsEnd(compiled, nth(compiled, "exit", 0))),
    `${source} (its first exit an end, falls through)`,
  );
  const body = (table: ProgramTable) =>
    [
      "while (true) {",
      condition(table, plan, nth(plan, "loopStart", 0)),
      "if (!value) break;",
      `return rt.end(null, ${table.place(nth(plan, "end", 0))});`,
      "}",
      `return rt.end(null, ${table.place(closingEnd(plan))});`,
    ].join(" ");
  for (const hostValue of [true, false])
    assert.equal(await ending(plan, body, CONDITION, hostValue), "failed", String(hostValue));
});

test("the fall-through refuses a plan whose main.tease does not end with an exit", () => {
  const once = fallThroughLastExit(compileValidPlan("exit"));
  assert.throws(() => fallThroughLastExit(once), /does not end with an 'exit'/u);
});
