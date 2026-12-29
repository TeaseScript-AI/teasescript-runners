import assert from "node:assert/strict";
import { test } from "node:test";
import { compileSourceWithBackend } from "../../src/compiler.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { isOwnFault, RuntimeFault } from "../../src/runtime/errors.js";
import type { TypePlan } from "../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { repairedLoad } from "../../src/runtime/expression-rules/storage-load.js";
import { assertValueType, matchesValueType } from "../../src/runtime/values/value-types.js";
import type { CheckerPlan } from "../../src/type-inference/backend.js";
import { checker } from "../../src/type-inference/checker/index.js";

function compile(source: string) {
  let choice: CheckerPlan | undefined;
  const result = compileSourceWithBackend(
    source,
    {},
    {
      name: "checker",
      analyze(request) {
        const answer = checker.analyze(request);
        choice = answer.checked.coreChecks?.checker;
        return answer;
      },
    },
  );
  assert.ok(result.plan, JSON.stringify(result.diagnostics));
  assert.ok(choice);
  return { plan: result.plan, choice };
}

test("V30 §§11, 14, each call selects a body that checks its own captured variable", () => {
  const { plan, choice } = compile(`let prize: integer | string = 7
function keep(value) {
  let mine = value
  showPermanentButton "Keep" { mine = prize }
}
keep(1)
keep(2)
keep("a")
exit`);
  const calls = plan.instructions.filter((i) => i.kind === "callFunction");
  assert.equal(calls.length, 3);
  assert.equal(calls[0]!.functionId, calls[1]!.functionId);
  assert.notEqual(calls[0]!.functionId, calls[2]!.functionId);
  assert.equal(plan.functions.filter((f) => f.name === "keep").length, 2);
  const second = plan.functions.find((f) => f.specializationOf);
  assert.ok(second);
  const changed = plan.functions.map((f) =>
    f === second ? { ...f, parameters: f.parameters.map((p) => ({ ...p, name: "another" })) } : f,
  );
  assert.equal(validateInstructionPlan({ ...plan, functions: changed }).valid, false);
  assert.deepEqual(
    plan.instructions
      .filter((i) => i.kind === "assign")
      .map((i) => i.typeCheck?.type.kind)
      .sort(),
    ["integer", "string"],
  );
  const instructions = plan.instructions.map((i) =>
    i === calls[0] ? { ...i, functionId: calls[2]!.functionId } : i,
  );
  assert.throws(() => choice.verify({ ...plan, instructions }), /Wrong call body/);
});

test("ADR 0021 rule 1.1, the initializer decides ahead of an earlier function store", () => {
  const source = `function setPrize { prize = "gold" }
let prize = 1
setPrize()
exit`;
  const result = compileSourceWithBackend(source, {}, checker);
  assert.deepEqual(
    result.diagnostics.map((d) => [d.code, d.severity, d.span.start.line + 1]),
    [["TSV041", "error", 1]],
  );
});

test("V30 §§11, 12, an identity call in a loop keeps a list's kind after its input settles", () => {
  const prior = `function keep(p) { return p }
let x = [1]
let y = []
if askBoolean("Now?") { y = [] } else { y = keep(x) }
repeat 2 { y = keep(y) }
y = keep(y)
`;
  compile(prior + 'while askBoolean("Again?") { y = x }\nexit');
  const wrong = compileSourceWithBackend(
    prior + 'while askBoolean("Again?") { y = [x] }\nexit',
    {},
    checker,
  );
  assert.deepEqual(
    wrong.diagnostics.map((d) => [d.severity, d.span.start.line + 1]),
    [["error", 7]],
  );
});

test("V30 §13, a body cannot index a variable that can only hold null", () => {
  const result = compileSourceWithBackend(
    `let x = null
showPermanentButton "Set" { x = x[0] }
say "Ready"
exit`,
    {},
    checker,
  );
  assert.deepEqual(
    result.diagnostics.map((d) => [d.code, d.severity, d.span.start.line + 1]),
    [["TSV041", "error", 2]],
  );
});

test("V30 §13, a written union reaches the literal inside the list", () => {
  const script = `function show(xs: (integer | string)[][]) { say xs[0][1] }
show([[1, "a"]])
exit`;
  compile(script);
  const plain = compileSourceWithBackend(
    script.replace(": (integer | string)[][]", ""),
    {},
    checker,
  );
  assert.deepEqual(
    plain.diagnostics.map((d) => [d.code, d.severity, d.span.start.line + 1]),
    [["TSV041", "error", 2]],
  );
});

test("V30 §11, the body needs its own test of an annotated optional parameter", () => {
  const result = compileSourceWithBackend(
    'function showFile(file: string?) { let name: string = file }\nshowFile("notes")\nexit',
    {},
    checker,
  );
  assert.deepEqual(
    result.diagnostics.map((d) => [d.code, d.severity, d.span.start.line + 1]),
    [["TSV041", "error", 1]],
  );
});

test("V30 §13, a body can store the one matching member of a captured union", () => {
  const script = `function keep(v) { return v }
let x = [1]
let y = false
if askBoolean("Clear?") { y = null }
say keep(y), instant
showPermanentButton "Set" { x = keep(y) }
say "Ready"
exit`;
  const result = compileSourceWithBackend(script, {}, checker);
  assert.deepEqual(
    result.diagnostics.map((d) => [d.severity, d.span.start.line + 1]),
    [["warning", 6]],
  );
  const store = result.plan?.instructions.find(
    (i) => i.kind === "assign" && i.typeCheck?.place === "'x'",
  );
  assert.ok(store?.kind === "assign" && store.typeCheck && !store.typeCheck.proved);
  const plain = compileSourceWithBackend(
    script.replace('showPermanentButton "Set" { x = keep(y) }', "x = keep(y)"),
    {},
    checker,
  );
  assert.deepEqual(
    plain.diagnostics.map((d) => [d.severity, d.span.start.line + 1]),
    [["error", 6]],
  );
});

test("ADR 0033 §3, a copy waits for its source's circle even when its own store comes first", () => {
  const before = `function keep(p) { return p }
let y = null
if askBoolean("Again?") { y = keep(y) }
let saved = y
`;
  const after = `function put(v) { y = v }
put(1)
exit`;
  compile(before + "saved = 1\n" + after);
  const wrong = compileSourceWithBackend(before + "saved = false\n" + after, {}, checker);
  assert.deepEqual(
    wrong.diagnostics.map((d) => [d.severity, d.span.start.line + 1]),
    [["error", 5]],
  );
});

test("V30 §§5, 12, an operand and its check must feed the right side of the right operation", () => {
  const { plan, choice } = compile("let score = 2\nlet rest = score - 1\nexit");
  const instructions = plan.instructions.map((instruction) => {
    if (instruction.kind !== "declareBinding" || instruction.value.kind !== "binary")
      return instruction;
    const value = instruction.value;
    return { ...instruction, value: { ...value, left: value.right, right: value.left } };
  });
  assert.throws(() => choice.verify({ ...plan, instructions }), /Wrong input/);
});

test("ADR 0033 §7, losing a store check or widening its proof fails plan verification", () => {
  const { plan, choice } = compile("let score = 1\nsay score + 2, instant\nexit");
  const [store, ...tail] = plan.instructions;
  assert.ok(store?.kind === "declareBinding" && store.typeCheck?.proved);
  const { typeCheck, ...other } = store;
  assert.throws(
    () => choice.verify({ ...plan, instructions: [other, ...tail] }),
    /Missing type check/,
  );
  const wider = { ...store, typeCheck: { ...typeCheck, type: { kind: "number" as const } } };
  assert.throws(
    () => choice.verify({ ...plan, instructions: [wider, ...tail] }),
    /Unexpected type check/,
  );
  const malformed = { ...store, typeCheck: { ...typeCheck, proved: false } };
  assert.equal(
    validateInstructionPlan({ ...plan, instructions: [malformed, ...tail] }).valid,
    false,
  );
  assert.ok(validateInstructionPlan(plan).valid);
  assert.throws(
    () => assertValueType("text", typeCheck, store.span),
    (error) => error instanceof RuntimeFault && error.code === "TSR103" && isOwnFault(error),
  );
  assert.throws(
    () => assertValueType("text", { type: typeCheck.type, place: typeCheck.place }, store.span),
    (error) => error instanceof RuntimeFault && error.code === "TSR058" && !isOwnFault(error),
  );
});

test("ADR 0033 §§7, 11, a stop before dead code cannot follow its first effect", () => {
  const { plan, choice } = compile('if false { say "never", instant }\nexit');
  const instructions = [...plan.instructions];
  const at = instructions.findIndex(
    (i) => i.kind === "evaluate" && i.expression.cellCheck?.type.kind === "never",
  );
  assert.ok(at >= 0);
  [instructions[at], instructions[at + 1]] = [instructions[at + 1]!, instructions[at]!];
  assert.throws(() => choice.verify({ ...plan, instructions }), /Late stop/);
});

test("ADR 0021 rule 1.10, the work limit reports one refusal with the function and call count", () => {
  const source = `function step(x) {
    let a = x + 1
    let b = a + 1
    return b + 1
  }
  say step(1), instant
  exit`;
  const { plan, diagnostics } = compileSourceWithBackend(
    source,
    { typeAnalysisWorkLimit: 45 },
    checker,
  );
  assert.equal(plan, null);
  assert.deepEqual(
    diagnostics.map((d) => d.code),
    ["TSC012"],
  );
  assert.match(diagnostics[0]!.message, /'step'.*1 kind/);
});

test("V30 §13, the short proof check accepts only what the full matcher accepts", () => {
  const integer = { kind: "integer" } as const;
  const either: TypePlan = { kind: "union", members: [integer, { kind: "string" }] };
  const span = { so: 0, eo: 1, sl: 0, el: 0, sc: 0, ec: 1 };
  const values: SerializableRuntimeValue[] = [null, true, "one", 1, 1.5];
  for (const element of [
    integer,
    either,
    { kind: "number" } as const,
    { kind: "boolean" } as const,
  ]) {
    const pairs = (v: SerializableRuntimeValue): [SerializableRuntimeValue, TypePlan][] => [
      [v, element],
      [
        { kind: "list", items: [1, v] },
        { kind: "list", element },
      ],
      [
        { kind: "set", items: [v] },
        { kind: "set", element },
      ],
      [
        { kind: "dict", entries: [{ key: "key", value: v }] },
        { kind: "dict", element },
      ],
      [
        { kind: "object", properties: [{ name: "field", value: v }] },
        { kind: "object", properties: [{ name: "field", type: element }] },
      ],
    ];
    for (const [value, type] of values.flatMap(pairs)) {
      const check = () => assertValueType(value, { place: "value", type, proved: true }, span);
      if (matchesValueType(value, type)) check();
      else assert.throws(check, (e) => e instanceof RuntimeFault && e.code === "TSR103");
    }
  }
});

test("V30 §25, a failed proof cannot silently replace a rescued record with its default", () => {
  const integer = { kind: "integer" } as const;
  const type: TypePlan = {
    kind: "object",
    properties: [
      { name: "kept", type: integer },
      { name: "items", type: { kind: "list", element: { kind: "object", properties: [] } } },
    ],
  };
  const record = (
    kept: number,
    ...items: SerializableRuntimeValue[]
  ): SerializableRuntimeValue => ({
    kind: "object",
    properties: [
      { name: "kept", value: kept },
      { name: "items", value: { kind: "list", items } },
    ],
  });
  const fallback = record(0);
  const rescue = (owed: TypePlan) =>
    repairedLoad(
      "saved",
      type,
      record(7, "bad"),
      fallback,
      () => {},
      () => [
        {
          typeCheck: { place: "saved", type: integer, proved: true },
          partChecks: [{ place: "kept", type: owed, path: [{ property: "kept" }] }],
        },
      ],
    );
  assert.deepEqual(rescue(integer), record(7));
  assert.deepEqual(rescue({ kind: "string" }), fallback);
});

test("V30 §13, a form outside the thread is refused at its line without a plan", () => {
  const result = compileSourceWithBackend(
    "let answer = 1\nsay answer * 2, instant\nexit",
    {},
    checker,
  );
  assert.equal(result.plan, null);
  assert.ok(
    result.diagnostics.some(
      (d) => d.code === "TSC014" && d.span.start.line === 1 && d.message.includes("*"),
    ),
  );
});
