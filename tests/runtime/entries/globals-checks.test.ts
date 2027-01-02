import assert from "node:assert/strict";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import { planLabel } from "../../../src/operand-labels.js";
import type {
  ExpressionPlan,
  Instruction,
  InstructionPlan,
  PartCheckPlan,
  TypeCheckPlan,
} from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { validatedPlanSha256 } from "../../../src/plan/plan-hash.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import { fromCanonical, toCanonical } from "../../../src/runtime/native/values/codec.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { directState } from "../../helpers/expected-play/direct-state.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";
import {
  compareModule,
  ending,
  facts,
  first,
  host,
  internalFault,
  named,
  playCompiled,
  program,
  say,
  sourceOf,
} from "./hand-written.js";
import { matched, Written } from "./written.js";

// `in` on `binary`, `fallbackCheck`, `partChecks` and the globals' entries in hand-written generated code, played and
// checked against their expected rows (failures first), and called directly where no valid plan reaches a failure.

const test = expectedTest(import.meta.url);

const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const object = (
  properties: Record<string, SerializableRuntimeValue>,
): SerializableRuntimeValue => ({
  kind: "object",
  properties: Object.entries(properties).map(([name, value]) => ({ name, value })),
});

/** A plan, its table and `exit`'s statement, for `source` with the host global `hostValue`, giving `warnings`. */
function compiled(source: string, warnings: readonly string[] = []) {
  const { plan, table } = program(source, undefined, warnings);
  return { plan, table, exit: `return rt.exit(null, ${table.place(first(plan, "exit").index)});` };
}

/** `plan` with the instruction at `index` replaced, still a valid plan, and a table for it. */
function changed(plan: InstructionPlan, index: number, instruction: Instruction) {
  const built: InstructionPlan = {
    ...plan,
    instructions: plan.instructions.map((each, at) => (at === index ? instruction : each)),
  };
  assert.equal(validateInstructionPlan(built).valid, true);
  named(built, `${sourceOf(plan)} (its plan changed)`);
  return { plan: built, table: new ProgramTable(built, validatedPlanSha256(built)) };
}

/** One session's library over a fresh state of `exit`, with `globals`, and its state. */
function direct(globals: Record<string, SerializableRuntimeValue> = {}) {
  return directState(compileValidPlan("exit"), { globals });
}

/** Whether `error` is today's fault `code` with `message` at place 0. */
function isFault(error: unknown, code: string, message: string): boolean {
  return (
    error instanceof RuntimeFault &&
    error.code === code &&
    error.message === message &&
    error.place === 0
  );
}

test("in gives today's answer for a number inside, at the ends of and outside a range, and for no number", async () => {
  // A switch's range case is today's `in`.
  for (const [range, inclusive] of [
    ["1..3", false],
    ["1..=3", true],
  ] as const) {
    const source = `switch hostValue {\n  case ${range} { say "in", instant }\n  default { say "out", instant }\n}\nexit`;
    const { plan, table, exit } = compiled(source);
    const subject = first(plan, "storeTemporary");
    const { index, instruction } = first(plan, "jumpIfFalse");
    const condition = instruction.condition;
    assert.ok(condition.kind === "binary" && condition.operator === "in");
    assert.ok(condition.right.kind === "range");
    const bounds = {
      inclusive,
      start: facts(plan, table, index, condition.right.start),
      end: facts(plan, table, index, condition.right.end),
    };
    const operator = {
      operator: "in",
      left: facts(plan, table, index, condition.left),
      right: facts(plan, table, index, condition.right),
    };
    const at = table.place(index, condition.span);
    const inside = say(plan, table, 0, '"in"', 3);
    const outside = say(plan, table, 1, '"out"', 4);
    const module = [
      `const t = rt.global(K[0], ${table.place(subject.index, subject.instruction.value.span)});`,
      `const r = rt.range(K[1], ${at}, rt.rangeStart(K[1], ${at}, 1), 3);`,
      `if (rt.binary(K[2], ${at}, t, r)) ${inside.code} else ${outside.code}`,
      exit,
    ].join(" ");
    const constants = [{ name: "hostValue" }, bounds, operator, inside.constant, outside.constant];
    for (const hostValue of [0, 1, 2, 2.5, 3, 4, -0, "2", null, list(2)])
      assert.equal(
        ending(await compareModule(plan, table, module, constants, host(hostValue))),
        "halted",
        `${range}: ${JSON.stringify(hostValue)}`,
      );
  }
});

test("in with no range on its right side is today's TSR035, a plan the compiler did not make", () => {
  const { rt } = direct();
  const operand = { place: 0, label: null, name: null, literal: false };
  assert.throws(
    () =>
      rt.binary({ operator: "in", left: operand, right: operand }, 0, 1, fromCanonical(list(1))),
    (error) =>
      isFault(
        error,
        "TSR035",
        internalFault("The plan applies 'in' to a list, but 'in' needs a range on its right side."),
      ),
  );
});

/** A program whose `let x` checks the part `part` of the host's value, a check the plan is given. */
function withPartChecks(parts: readonly PartCheckPlan[]) {
  const base = compiled("let x = hostValue\nexit");
  const { index, instruction } = first(base.plan, "declareBinding");
  const { plan, table } = changed(base.plan, index, { ...instruction, partChecks: parts });
  const at = table.place(index, instruction.value.span);
  const module = [
    `const v = rt.partChecks(K[1], ${at}, rt.global(K[0], ${at}));`,
    `return rt.exit(null, ${table.place(first(plan, "exit").index)});`,
  ].join(" ");
  return async (hostValue: SerializableRuntimeValue) =>
    ending(
      await compareModule(plan, table, module, [{ name: "hostValue" }, parts], host(hostValue)),
    );
}

test("partChecks checks the parts the plan names as today's, in its order, and passes a value without them", async () => {
  const integer = { kind: "integer" } as const;
  const run = withPartChecks([
    { path: [{ property: "a" }], type: integer, place: "'x.a'" },
    {
      path: [{ property: "xs" }, { element: true }],
      type: { kind: "string" },
      place: "an element of 'x.xs'",
    },
  ]);
  for (const value of [
    object({ a: 1, xs: list("p", "q") }),
    object({}),
    object({ b: "x" }),
    3,
    list(),
  ])
    assert.equal(await run(value), "halted", JSON.stringify(value));
  // The first part's failure comes before the second's; each names its own part.
  for (const value of [
    object({ a: "one", xs: list(1) }),
    object({ a: 1, xs: list("p", 2) }),
    object({ a: null }),
  ])
    assert.equal(await run(value), "failed", JSON.stringify(value));
});

test("fallbackCheck passes null and a fitting fallback, and fails another as today's", async () => {
  const base = program("let x = hostValue otherwise hostOther\nexit", {
    globals: ["hostValue", "hostOther"],
  });
  const { index, instruction } = first(base.plan, "declareBinding");
  const value = instruction.value;
  assert.ok(value.kind === "binary" && value.operator === "otherwise");
  const check: TypeCheckPlan = { type: { kind: "integer" }, place: "'x'" };
  const { plan, table } = changed(base.plan, index, {
    ...instruction,
    value: { ...value, fallbackCheck: check },
  });
  const left = table.place(index, value.left.span);
  const right = table.place(index, value.right.span);
  const module = [
    `let v = rt.global(K[0], ${left});`,
    `if (v === null) v = rt.fallbackCheck(K[2], ${right}, rt.global(K[1], ${right}));`,
    `return rt.exit(null, ${table.place(first(plan, "exit").index)});`,
  ].join(" ");
  const run = async (hostValue: SerializableRuntimeValue, hostOther: SerializableRuntimeValue) =>
    ending(
      await compareModule(
        plan,
        table,
        module,
        [{ name: "hostValue" }, { name: "hostOther" }, check],
        { seed: 7, globals: { hostValue, hostOther } },
      ),
    );
  assert.equal(await run(1, "x"), "halted");
  assert.equal(await run(null, 2), "halted");
  assert.equal(await run(null, null), "halted");
  assert.equal(await run(null, "x"), "failed");
  assert.equal(await run(null, 2.5), "failed");
});

/** `global g… = <start>` then `body`: generated code begins, evaluates by `start`, ends, and runs `rest`. */
function declaredGlobal(source: string, warnings: readonly string[] = []) {
  const { plan, table, exit } = compiled(source, warnings);
  const { index, instruction } = first(plan, "declareGlobal");
  return {
    plan,
    table,
    exit,
    index,
    instruction,
    begin: table.place(index),
    value: table.place(index, instruction.value.span),
  };
}

test("a global's start value is checked, copied and set as today's, and a draw inside it fails as today's", async () => {
  // A typed start value: one that fits, and one that does not (V30's warning for outside data, #5938).
  const typed = declaredGlobal("global g: integer = hostValue\nexit", ["TSV041"]);
  const typedModule = [
    `rt.beginGlobal(K[0], ${typed.begin});`,
    `rt.declareGlobal(K[1], ${typed.value}, rt.global(K[2], ${typed.value}));`,
    typed.exit,
  ].join(" ");
  const typedConstants = [
    { name: "g" },
    { name: "g", check: typed.instruction.typeCheck ?? null },
    { name: "hostValue" },
  ];
  assert.notEqual(typed.instruction.typeCheck, undefined);
  for (const [hostValue, ended] of [
    [3, "halted"],
    ["three", "failed"],
    [null, "failed"],
  ] as const)
    assert.equal(
      ending(
        await compareModule(typed.plan, typed.table, typedModule, typedConstants, host(hostValue)),
      ),
      ended,
      String(hostValue),
    );
  // The global is a copy: a store into it leaves the host's list as it was.
  const copied = declaredGlobal("global g = hostValue\ng[0] = 9\nexit");
  const copiedModule = [
    `rt.beginGlobal(K[0], ${copied.begin});`,
    `rt.declareGlobal(K[1], ${copied.value}, rt.global(K[2], ${copied.value}));`,
    "rt.global(K[0], 0)[0] = 9;",
    copied.exit,
  ].join(" ");
  assert.equal(
    ending(
      await compareModule(
        copied.plan,
        copied.table,
        copiedModule,
        [{ name: "g" }, { name: "g", check: null }, { name: "hostValue" }],
        host(list(1)),
      ),
    ),
    "halted",
  );
  // A list shown in the start value draws: today's TSR067, at the part; a number shows.
  const drawing = declaredGlobal('global g = "${hostValue}"\nsay "${hostValue}", instant\nexit');
  const value = drawing.instruction.value;
  assert.ok(value.kind === "template");
  const part = value.parts.find((each) => each.kind === "expression");
  assert.ok(part?.kind === "expression");
  const partPlace = drawing.table.place(drawing.index, part.expression.span);
  const shownPart = first(drawing.plan, "say");
  const shownValue = shownPart.instruction.value;
  assert.ok(shownValue.kind === "template");
  const shownExpression = shownValue.parts.find((each) => each.kind === "expression");
  assert.ok(shownExpression?.kind === "expression");
  const sayPartPlace = drawing.table.place(shownPart.index, shownExpression.expression.span);
  const shown = say(
    drawing.plan,
    drawing.table,
    0,
    `rt.textPart(K[4], ${sayPartPlace}, "", rt.global(K[2], ${sayPartPlace}))`,
    5,
  );
  const drawingModule = [
    `rt.beginGlobal(K[0], ${drawing.begin});`,
    `const t = rt.textPart(K[3], ${partPlace}, "", rt.global(K[2], ${partPlace}));`,
    `rt.declareGlobal(K[1], ${drawing.value}, t);`,
    shown.code,
    drawing.exit,
  ].join(" ");
  const textFacts = (expression: ExpressionPlan, template: ExpressionPlan, index: number) => ({
    part: {
      place: drawing.table.place(index, expression.span),
      label: planLabel(expression, drawing.plan),
      name: planLabel(expression, drawing.plan),
      literal: false,
    },
    next: "",
    template: drawing.table.place(index, template.span),
  });
  const drawingConstants = [
    { name: "g" },
    { name: "g", check: null },
    { name: "hostValue" },
    textFacts(part.expression, value, drawing.index),
    textFacts(shownExpression.expression, shownValue, shownPart.index),
    shown.constant,
  ];
  for (const [hostValue, ended] of [
    [list(1, 2), "failed"],
    [3, "halted"],
  ] as const)
    assert.equal(
      ending(
        await compareModule(
          drawing.plan,
          drawing.table,
          drawingModule,
          drawingConstants,
          host(hostValue),
        ),
      ),
      ended,
      JSON.stringify(hostValue),
    );
});

test("after a start value ends, draws are today's again: the owner is back to null", async () => {
  const { rt, state } = direct({ hostValue: list(1, 2, 3) });
  rt.beginGlobal({ name: "g" }, 0);
  assert.deepEqual(state.startValue, { kind: "global", name: "g" });
  assert.throws(
    () =>
      rt.property(
        { name: "random()", object: { label: null } },
        0,
        rt.global({ name: "hostValue" }, 0),
      ),
    (error) => error instanceof RuntimeFault && error.code === "TSR067",
  );
  rt.declareGlobal({ name: "g", check: null }, 0, 1);
  assert.equal(state.startValue, null);
  const before = state.snapshot.rng.state;
  rt.property(
    { name: "random()", object: { label: null } },
    0,
    rt.global({ name: "hostValue" }, 0),
  );
  assert.notEqual(state.snapshot.rng.state, before, "a draw advances the generator");
});

test("a global's declaration of a name the globals hold is today's TSR001, before its start value", () => {
  const { rt, state } = direct({ g: 1 });
  assert.throws(
    () => rt.beginGlobal({ name: "g" }, 0),
    (error) => isFault(error, "TSR001", internalFault("The plan sets up global 'g' twice.")),
  );
  assert.equal(state.startValue, null);
});

test("an assignment to a global checks, copies and stores as today's", async () => {
  const typed = declaredGlobal("global g: integer = 1\ng = hostValue\nsay g, instant\nexit", [
    "TSV041",
  ]);
  const { index, instruction } = first(
    typed.plan,
    "assign",
    (each) => each.target.kind === "identifier",
  );
  assert.ok(instruction.target.kind === "identifier" && instruction.typeCheck !== undefined);
  const value = table(typed, index, instruction.value.span);
  const target = table(typed, index, instruction.target.span);
  const shown = say(typed.plan, typed.table, 0, "rt.global(K[0], 0)", 4);
  const module = [
    `rt.beginGlobal(K[0], ${typed.begin});`,
    `rt.declareGlobal(K[1], ${typed.value}, 1);`,
    `const v = rt.typeCheck(K[3], ${value}, rt.global(K[2], ${value}));`,
    `rt.assignGlobal(K[0], ${target}, v);`,
    shown.code,
    typed.exit,
  ].join(" ");
  const constants = [
    { name: "g" },
    { name: "g", check: typed.instruction.typeCheck ?? null },
    { name: "hostValue" },
    instruction.typeCheck,
    shown.constant,
  ];
  for (const [hostValue, ended] of [
    [5, "halted"],
    ["five", "failed"],
  ] as const)
    assert.equal(
      ending(await compareModule(typed.plan, typed.table, module, constants, host(hostValue))),
      ended,
      String(hostValue),
    );
  // The stored value is a copy: a store into the global leaves the host's list as it was.
  const untyped = declaredGlobal("global g = [0]\ng = hostValue\ng[0] = 9\nexit", [
    "TSV041",
    "TSV043",
  ]);
  const assign = first(untyped.plan, "assign", (each) => each.target.kind === "identifier");
  const copiedModule = [
    `rt.beginGlobal(K[0], ${untyped.begin});`,
    `rt.declareGlobal(K[1], ${untyped.value}, rt.list(null, ${untyped.value}, [0]));`,
    `let v = rt.global(K[2], ${table(untyped, assign.index, assign.instruction.value.span)});`,
    assign.instruction.typeCheck === undefined
      ? ""
      : `v = rt.typeCheck(K[3], ${table(untyped, assign.index, assign.instruction.value.span)}, v);`,
    `rt.assignGlobal(K[0], ${table(untyped, assign.index, assign.instruction.target.span)}, v);`,
    "rt.global(K[0], 0)[0] = 9;",
    untyped.exit,
  ].join(" ");
  assert.equal(
    ending(
      await compareModule(
        untyped.plan,
        untyped.table,
        copiedModule,
        [
          { name: "g" },
          { name: "g", check: untyped.instruction.typeCheck ?? null },
          { name: "hostValue" },
          assign.instruction.typeCheck ?? null,
        ],
        host(list(1)),
      ),
    ),
    "halted",
  );
});

test("an assignment or a join to a name no global has, or to a speaker's own global, is today's defect, and changes nothing", () => {
  const speaker: SerializableRuntimeValue = {
    kind: "speakerReference",
    speakerId: 0,
    identifier: "Mia",
  };
  const { rt, state } = direct({ Mia: speaker });
  const faults = [
    ["nobody", "TSR002", "The plan assigns to 'nobody' but does not declare it."],
    [
      "Mia",
      "TSR034",
      "The plan assigns to speaker 'Mia', whose name always refers to that speaker.",
    ],
  ] as const;
  for (const [name, code, message] of faults) {
    const fault = (error: unknown) => isFault(error, code, internalFault(message));
    assert.throws(() => rt.assignGlobal({ name }, 0, 1), fault);
    assert.throws(() => rt.appendGlobal({ typeCheck: null, name }, 0, [], [1]), fault);
  }
  assert.deepEqual(toCanonical(state.globals.get("Mia")!), speaker);
  assert.equal(state.globals.has("nobody"), false);
  // A global that holds another speaker is an ordinary global.
  const other = direct({ g: speaker });
  other.rt.assignGlobal({ name: "g" }, 0, 1);
  assert.equal(other.state.globals.get("g"), 1);
});

/** The declaration of `w`'s first global, its start value `start`. */
function begun(w: Written, start: string): string[] {
  const { index, instruction } = w.at("declareGlobal");
  const name = instruction.name;
  return [
    `rt.beginGlobal(${w.K({ name })}, ${w.place(index)});`,
    `rt.declareGlobal(${w.K({ name, check: instruction.typeCheck ?? null })}, ${w.place(index, instruction.value)}, ${start});`,
  ];
}

/** The `n`th assignment's `+=` into a global, read and offered to `rt.appendGlobal`, which must join in place. */
function joinedInPlace(w: Written, right: string, n = 0): string[] {
  const { index, instruction } = w.at("assign", n);
  const { value, target } = instruction;
  assert.ok(value.kind === "binary" && target.kind === "identifier");
  return [
    `const l = rt.global(${w.K({ name: target.name })}, ${w.place(index, value.left)}); const r = ${right};`,
    `if (!rt.appendGlobal(${w.K({ typeCheck: instruction.typeCheck ?? null, name: target.name })}, ${w.place(index, value)}, l, r)) throw new Error("no join in place");`,
  ];
}

test("a join into a global appends to the list it holds, itself included, with its type and length checked, as today's", async () => {
  const w = new Written("global gs = [1, 2]\ngs += gs\nsay gs, instant\nexit");
  const body = [
    ...begun(w, "[1, 2]"),
    ...joinedInPlace(w, "l"),
    w.say(0, `rt.global(${w.K({ name: "gs" })}, 0)`),
    w.exit(),
  ];
  assert.equal(matched(await w.compare(body)), "halted");
  const typed = new Written("global gs: list[integer] = [1]\ngs += hostValue\nexit", {
    warnings: ["TSV041", "TSV043"],
  });
  const typeCheck = typed.at("assign").instruction.typeCheck ?? null;
  assert.ok(typeCheck !== null);
  const { rt, state } = direct({ gs: list(1) });
  const held = state.globals.get("gs")!;
  assert.equal(rt.appendGlobal({ typeCheck, name: "gs" }, 0, held, [2]), true);
  assert.equal(rt.appendGlobal({ typeCheck, name: "gs" }, 0, held, ["a"]), false);
  assert.deepEqual(toCanonical(state.globals.get("gs")!), list(1, 2));
  // past the longest list's length and the limit (1,000,000): today's TSR088 at the join's place, nothing joined
  const long = direct({ gs: { kind: "list", items: Array.from({ length: 500_001 }, () => 0) } });
  const longest = long.state.globals.get("gs")!;
  assert.throws(
    () => long.rt.appendGlobal({ typeCheck: null, name: "gs" }, 0, longest, longest),
    (error) => error instanceof RuntimeFault && error.code === "TSR088" && error.place === 0,
  );
  const after = long.state.globals.get("gs");
  assert.ok(Array.isArray(after) && after.length === 500_001);
});

test("a join into a global whose right side changes the global's list in place joins what was read before, as today's; one whose left is no longer the global's list gives false", async () => {
  {
    // `removeFirst`, written as the list's own change: the left is read as a copy, so no join in place takes it
    const w = new Written("global gs = [1, 2]\ngs += [gs.removeFirst()]\nsay gs, instant\nexit");
    const { index, instruction } = w.at("assign");
    const { value } = instruction;
    assert.ok(value.kind === "binary");
    const gs = w.K({ name: "gs" });
    const left = w.place(index, value.left);
    const join = w.K({
      operator: "+",
      left: w.facts(index, value.left),
      right: w.facts(index, value.right),
    });
    const body = [
      ...begun(w, "[1, 2]"),
      `const l = rt.copy(rt.global(${gs}, ${left})); const r = [rt.global(${gs}, 0).shift()];`,
      `if (rt.appendGlobal(${w.K({ typeCheck: null, name: "gs" })}, ${w.place(index, value)}, l, r)) throw new Error("a join in place");`,
      `rt.assignGlobal(${gs}, ${left}, rt.binary(${join}, ${w.place(index, value)}, l, r));`,
      w.say(0, `rt.global(${gs}, 0)`),
      w.exit(),
    ];
    assert.equal(matched(await w.compare(body)), "halted");
  }
  const { rt, state } = direct({ gs: list(1) });
  const old = state.globals.get("gs")!;
  rt.assignGlobal({ name: "gs" }, 0, [9]);
  assert.equal(rt.appendGlobal({ typeCheck: null, name: "gs" }, 0, old, [5]), false);
  assert.deepEqual(toCanonical(old), list(1));
  assert.deepEqual(toCanonical(state.globals.get("gs")!), list(9));
});

test("a join into a global in a call freezes a caller's pending reference rooted at the global, as a store does today", async () => {
  // the caller's store goes into the list it prepared, which no longer is the global's; the function is a region of
  // its own: the compiler's output
  const w = new Written(
    "global g = [1]\nfunction f {\n    g += [7]\n    return 5\n}\ng[0] = f()\nsay g, instant\nexit",
  );
  const trace = await w.compiled([
    "appendGlobal",
    "prepareGlobal",
    "validateTarget",
    "storeIndex",
    "call",
    "release",
  ]);
  assert.equal(matched(trace), "halted");
});

test("a fresh session refuses an item outside a typed global's list type wherever it could enter the list, as today's", async () => {
  // (each with V30 §13's warnings for outside data where it enters the list)
  for (const [form, h, warnings] of [
    ["global gs: list[integer] = h", list("a"), ["TSV041", "TSV041"]],
    ["global gs: list[integer] = [1]\ngs = h", list("a"), ["TSV041", "TSV041"]],
    ["global gs: list[integer] = [1]\ngs += h", list("a"), ["TSV041", "TSV043"]],
    ["global gs: list[integer] = [1]\ngs[0] = h", "a", ["TSV041"]],
    ["global gs: list[integer] = [1]\ngs.add(h)", "a", ["TSV041"]],
    // (numeric text, whose whole value would take a toInteger hint: an element addAll adds takes none, #1683)
    ["global gs: list[integer] = [1]\ngs.addAll(h)", list(2, "3"), ["TSV041"]],
  ] as const) {
    const source = `${form}\nsay gs, instant\nexit`;
    const plan = named(compileValidPlan(source, { globals: ["h"] }, warnings), source);
    const trace = await playCompiled(plan, [], { seed: 7, globals: { h } });
    assert.equal(matched(trace), "failed", form);
  }
});

test("a join before the let of its name, in a function, is a top-level variable's, never appendGlobal", () => {
  // #3292: the name is no declared global, so the generator calls `appendField`, then `unsetStore`, never
  // `appendGlobal`; its play with a host global of the name is `host-global-names.test.ts`'s.
  for (const source of [
    "function grow {\n  t += [3]\n}\ngrow()\nlet t = [0]\nexit",
    "function grow {\n  t = [3]\n}\ngrow()\nlet t = [0]\nexit",
  ]) {
    const plan = named(compileValidPlan(source), source);
    assert.doesNotMatch(generateJavaScript(plan).module, /rt\.appendGlobal\(/u, source);
  }
});

/** A place of `program`'s table at its instruction `index` and `span`. */
function table(
  program: { readonly table: ProgramTable },
  index: number,
  span: Parameters<ProgramTable["place"]>[1],
): number {
  return program.table.place(index, span);
}
