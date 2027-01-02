import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/index.js";
import type { InstructionPlan, TypePlan, TypePlanName } from "../../src/plan/model.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { closing, says } from "../compiler-javascript/played.js";
import { wrongRow } from "../compiler-javascript/waiting/played-rows.js";
import { compileValidPlan as plan } from "../helpers/compile-valid-plan.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** A session on generated code with no reading pause after a say. */
const IMMEDIATE = { seed: 7, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };

test("compiles if and else so that only the selected branch runs", async () => {
  const source = ["if false {", '  say "yes"', "} else {", '  say "no"', "}", "exit"].join("\n");
  // The branch that the literal rules out is reported as code that never runs.
  const branchPlan = plan(source, {}, ["TSV065"]);
  const lines = [...says("no"), closing()];
  const row = { files: source, plan: branchPlan, fresh: IMMEDIATE, lines };
  assert.equal(await wrongRow({ ...row, ways: ["-"] }), null);
});

test("preserves relevant statement and nested expression source spans", () => {
  const statement = "let total = 1 + 2";
  const compiled = plan(`${statement}\nexit`);
  const instruction = compiled.instructions[0];

  assert.equal(instruction?.kind, "declareBinding");
  if (instruction?.kind !== "declareBinding") return;
  assert.deepEqual([instruction.span.so, instruction.span.eo], [0, statement.length]);
  assert.deepEqual(
    [instruction.value.span.so, instruction.value.span.eo],
    [statement.indexOf("1"), statement.length],
  );
});

test("survives JSON stringify and parse as an equal, valid plan", () => {
  const original = plan('let value = [1, 2]\nsay "${value.first}"\nexit');
  const restored: unknown = JSON.parse(JSON.stringify(original));

  assert.equal(validateInstructionPlan(restored).valid, true);
  assert.deepEqual(restored, original);
});

test("contains no non-JSON-safe values and rejects them when supplied", () => {
  const compiled = plan("let value = { nested: set[1, 2] }\nexit");
  assert.doesNotThrow(() => JSON.stringify(compiled));
  assert.equal(findNonJsonValue(compiled), null);

  // EVIDENCE: fixture: parse the JSON-safe compiled plan into the mutable declaration shape of its set literal for invalid-value injection.
  const malformed = JSON.parse(JSON.stringify(compiled)) as {
    instructions: Array<{
      value: { properties: Array<{ value: { elements: Array<Record<string, unknown>> } }> };
    }>;
  };
  // A known literal-value field, so the rejection is about the value and not about an unknown key.
  malformed.instructions[0]!.value.properties[0]!.value.elements[0]!.value = () => undefined;
  const validation = validateInstructionPlan(malformed);
  assert.ok(
    validation.errors.some(
      (error) =>
        error.code === "TSC002" &&
        error.path === "$.instructions[0].value.properties[0].value.elements[0].value",
    ),
    JSON.stringify(validation.errors),
  );
});

test("compiler-produced plans remain deeply frozen", () => {
  const compiled = plan("let value = { nested: [{ deeper: 1 }, { deeper: 2 }] }\nexit");
  // Freezing skips already-frozen nodes, so one shallow-frozen node could hide mutable children.
  const unfrozen: string[] = [];
  const visit = (value: unknown, path: string): void => {
    if (typeof value !== "object" || value === null) return;
    if (!Object.isFrozen(value)) unfrozen.push(path);
    for (const [key, nested] of Object.entries(value)) visit(nested, `${path}.${key}`);
  };
  visit(compiled, "plan");
  assert.deepEqual(unfrozen, []);
});

function findNonJsonValue(value: unknown, active = new Set<object>()): string | null {
  if (value === null || typeof value === "string" || typeof value === "boolean") return null;
  if (typeof value === "number") return Number.isFinite(value) ? null : "number";
  if (typeof value !== "object") return typeof value;
  if (active.has(value)) return "cycle";
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
    return "prototype";
  }
  active.add(value);
  for (const nested of Object.values(value)) {
    const failure = findNonJsonValue(nested, active);
    if (failure !== null) return failure;
  }
  active.delete(value);
  return null;
}

test("say lowers smart, exact, and instant pacing with explicit skip policy", () => {
  const compiled = plan('say skippable "a"\nsay unskippable "b", 1.5 s\nsay "c", instant\nexit');
  const loweredPacing = compiled.instructions.map((instruction) => {
    if (instruction.kind !== "say") return instruction.kind;
    const pacingKind =
      instruction.pacing === "smart" || instruction.pacing === "instant"
        ? instruction.pacing
        : instruction.pacing.kind;
    return [instruction.skipPolicy, pacingKind];
  });

  assert.deepEqual(loweredPacing, [
    ["skippable", "smart"],
    ["unskippable", "duration"],
    [null, "instant"],
    "exit",
    "end",
  ]);
});

test("say lowering preserves contextual skip words as value identifiers", () => {
  const compiled = plan(
    [
      'let skippable = "one"',
      'let unskippable = "two"',
      "say skippable",
      "say unskippable",
      "say skippable, instant",
      "exit",
    ].join("\n"),
  );
  const says = compiled.instructions.filter(
    (instruction): instruction is Extract<typeof instruction, { kind: "say" }> =>
      instruction.kind === "say",
  );

  assert.deepEqual(
    says.map((instruction) => [instruction.skipPolicy, instruction.value.kind, instruction.pacing]),
    [
      [null, "identifier", "smart"],
      [null, "identifier", "smart"],
      [null, "identifier", "instant"],
    ],
  );
});

// Each written type's plan, stated from V30 §13 and ADR 0021 (rules 1.7, 3.2): an open collection's element and an
// object's properties are what a check leaves out; a union lists its distinct members in `union`'s canonical order
// (`src/static-types.ts`: first written, a wider numeric member in its family's first slot).
const named = (kind: TypePlanName): TypePlan => ({ kind });
const listOf = (element: TypePlan | null): TypePlan => ({ kind: "list", element });
const setOf = (element: TypePlan | null): TypePlan => ({ kind: "set", element });
const dictOf = (element: TypePlan | null): TypePlan => ({ kind: "dict", element });
const unionOf = (...members: TypePlan[]): TypePlan => ({ kind: "union", members });
const [integer, string, nothing] = [named("integer"), named("string"), named("null")];
const anyObject: TypePlan = { kind: "object", properties: [] };
const WRITTEN_TYPES: readonly (readonly [string, TypePlan])[] = [
  ...(
    [
      "string",
      "boolean",
      "integer",
      "number",
      "date",
      "time",
      "datetime",
      "absoluteDateTime",
      "duration",
      "calendarDuration",
      "angle",
      "range",
      "speaker",
      "timer",
      "media",
      "messageHandle",
      "script",
      "regex",
      "null",
    ] as const satisfies readonly TypePlanName[]
  ).map((name) => [name, named(name)] as const),
  ["object", anyObject],
  ["object?", unionOf(anyObject, nothing)],
  ["list", listOf(null)],
  ["set", setOf(null)],
  ["dict", dictOf(null)],
  ["list[integer]", listOf(integer)],
  ["set[integer]", setOf(integer)],
  ["dict[string, integer]", dictOf(integer)],
  ["integer?", unionOf(integer, nothing)],
  ["list[integer]?", unionOf(listOf(integer), nothing)],
  ["set[integer]?", unionOf(setOf(integer), nothing)],
  ["dict[string, integer]?", unionOf(dictOf(integer), nothing)],
  ["integer | string", unionOf(integer, string)],
  ["(integer | string) | boolean", unionOf(integer, string, named("boolean"))],
  ["list[integer | string]", listOf(unionOf(integer, string))],
  ["set[integer | string]", setOf(unionOf(integer, string))],
  ["dict[string, integer | string]", dictOf(unionOf(integer, string))],
  ["list[integer?]", listOf(unionOf(integer, nothing))],
  ["set[list[integer]]", setOf(listOf(integer))],
  ["(integer)", integer],
  ["integer | number", named("number")],
  ["integer | integer", integer],
  ["null?", nothing],
  ["integer | string | number", unionOf(named("number"), string)],
  ["(null | integer)?", unionOf(nothing, integer)],
];

type Instruction = InstructionPlan["instructions"][number];

/** The first instruction of `kind` in `compiled` that `picks` accepts. */
function instructionOf<Kind extends Instruction["kind"]>(
  compiled: InstructionPlan,
  kind: Kind,
  picks: (instruction: Extract<Instruction, { kind: Kind }>) => boolean,
): Extract<Instruction, { kind: Kind }> {
  const found = compiled.instructions
    .filter(
      (instruction): instruction is Extract<Instruction, { kind: Kind }> =>
        instruction.kind === kind,
    )
    .find(picks);
  assert.ok(found !== undefined, kind);
  return found;
}

test("a declared place's plan names its written type, the type its store check uses", () => {
  const compile = (source: string): InstructionPlan => {
    const compiled = compileSource(source, { globals: ["hostValue"] });
    assert.ok(compiled.plan !== null, JSON.stringify(compiled.diagnostics));
    return compiled.plan;
  };
  const functionNamed = (compiled: InstructionPlan, name: string) =>
    compiled.functions.find((definition) => definition.name === name)!;
  for (const [written, expected] of WRITTEN_TYPES) {
    const compiled = compile(
      [
        `global g: ${written} = hostValue`,
        `let l: ${written} = hostValue`,
        `function supplied(p: ${written}) {`,
        "  return",
        "}",
        "supplied(hostValue)",
        `function defaulted(q: ${written} = hostValue) {`,
        "  return",
        "}",
        "defaulted()",
        "global untypedGlobal = hostValue",
        "let untypedLet = hostValue",
        "function untyped(u) {",
        "  return",
        "}",
        "untyped(1)",
        "exit",
      ].join("\n"),
    );
    const global = instructionOf(compiled, "declareGlobal", (each) => each.name === "g");
    const local = instructionOf(compiled, "declareBinding", (each) => each.name === "l");
    const supplied = functionNamed(compiled, "supplied");
    const defaulted = functionNamed(compiled, "defaulted");
    const call = instructionOf(compiled, "callFunction", (each) => each.functionId === supplied.id);
    const bound = instructionOf(
      compiled,
      "bindDefaultParameter",
      (each) => each.functionId === defaulted.id,
    );
    assert.deepEqual(
      [
        [global.placeType, global.typeCheck?.type],
        [local.placeType, local.typeCheck?.type],
        [supplied.parameters[0]!.placeType, call.arguments[0]!.typeCheck?.type],
        [defaulted.parameters[0]!.placeType, bound.typeCheck?.type],
      ],
      Array.from({ length: 4 }, () => [expected, expected]),
      written,
    );
    assert.deepEqual(
      [
        instructionOf(compiled, "declareGlobal", (each) => each.name === "untypedGlobal"),
        instructionOf(compiled, "declareBinding", (each) => each.name === "untypedLet"),
        functionNamed(compiled, "untyped").parameters[0]!,
      ].map((place) => Object.hasOwn(place, "placeType")),
      [false, false, false],
      `${written}: untyped places`,
    );
  }
  // A known-fitting start value needs no check, and the place still names its type; the global's later store
  // (`default:`) is the one that checks.
  const known = compile(
    "let fixed: integer = 1\nglobal item: integer = hostValue, default: 1\nexit",
  );
  const fixed = instructionOf(known, "declareBinding", (each) => each.name === "fixed");
  const item = instructionOf(known, "declareGlobal", (each) => each.name === "item");
  assert.deepEqual(
    [fixed.placeType, fixed.typeCheck, item.placeType, item.typeCheck],
    [integer, undefined, integer, undefined],
  );
  assert.deepEqual(
    known.instructions.find((each) => each.kind === "assign")?.typeCheck?.type,
    integer,
  );
});

test("plan validation rejects malformed place types", () => {
  const compiled = plan(
    "global g: integer? = 1\nlet l: list[integer] = [1]\nfunction f(p: integer) {\n  return\n}\nf(1)\nexit",
  );
  const globalAt = compiled.instructions.findIndex((each) => each.kind === "declareGlobal");
  const letAt = compiled.instructions.findIndex((each) => each.kind === "declareBinding");
  type PlanJson = {
    instructions: Record<string, unknown>[];
    functions: { parameters: Record<string, unknown>[] }[];
  };
  for (const [path, malformed, owner] of [
    [
      `$.instructions[${globalAt}].placeType.kind`,
      { kind: "whole" },
      (json: PlanJson) => json.instructions[globalAt]!,
    ],
    [
      `$.instructions[${letAt}].placeType.element`,
      { kind: "list" },
      (json: PlanJson) => json.instructions[letAt]!,
    ],
    [
      "$.functions[0].parameters[0].placeType.members",
      { kind: "union", members: [] },
      (json: PlanJson) => json.functions[0]!.parameters[0]!,
    ],
  ] as const) {
    const changed: PlanJson = JSON.parse(JSON.stringify(compiled));
    assert.ok(Object.hasOwn(owner(changed), "placeType"), path);
    owner(changed).placeType = malformed;
    assert.deepEqual(
      validateInstructionPlan(changed).errors.map((error) => [error.code, error.path]),
      [["TSC002", path]],
    );
  }
});

test("plan validation refuses a duration constant that is not a whole number of milliseconds (#4130)", () => {
  const compiled = plan("let d = 1 ms\nlet c = 1 calendar day\nexit");
  type PlanJson = { instructions: { kind: string; value?: { milliseconds: number } }[] };
  const constants = compiled.instructions.flatMap((each, at) =>
    each.kind === "declareBinding" ? [at] : [],
  );
  assert.equal(constants.length, 2);
  for (const at of constants)
    for (const [milliseconds, errors] of [
      [0.4, [["TSC002", `$.instructions[${at}].value`]]],
      [1e16, []],
    ] as const) {
      const changed: PlanJson = JSON.parse(JSON.stringify(compiled));
      changed.instructions[at]!.value!.milliseconds = milliseconds;
      assert.deepEqual(
        validateInstructionPlan(changed).errors.map((error) => [error.code, error.path]),
        errors,
        `${at}: ${milliseconds}`,
      );
    }
});
