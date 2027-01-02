import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/index.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { skipping } from "../helpers/core-refusals.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";

const test = skipping(baseTest, import.meta.url);

// Ordinary source whose compiled plan contains every instruction and expression shape the compiler emits for it,
// plus function definitions, parameters, globals, speaker and object properties, dict entries, template parts, positional and
// named builtin arguments, static and prepared interaction payloads, and runtime type checks of host values at each kind
// of place.
const REPRESENTATIVE_SOURCE = [
  "function helper(value = 1) { return value }",
  "function typed(count: integer = capture(1)) { return count }",
  "function ranked(first: boolean): integer {",
  "  if first { return 1 }",
  "  return capture(2)",
  "}",
  'speaker vera { title: "Mistress" }',
  'global stored: integer = load "stored", default: 0',
  "speaker vera",
  "let values = [1, 2]",
  'let tags = set["a"]',
  'let record = { name: "x", nested: [0] }',
  "values.add(helper(2))",
  "record.nested[0] = helper()",
  'let table = dict{ a: helper(), ["b"]: 2 }',
  "table[capture(7)] = capture(8)",
  "let typedTable: dict[string, integer] = capture(9)",
  "let maybe: integer? = capture(3)",
  "record = capture(4)",
  "tags.add(capture(5))",
  "let rank = typed(capture(6)) + ranked(false)",
  "let flag = values.length > 0 and not false",
  "let interval = 1..=3",
  "let product = (1 + 2) * -3",
  "let named = capture(label: 1) + capture(2)",
  "let nested = helper(helper())",
  'if flag { say "yes" } else { say "no" }',
  "for item in values {",
  "  if item == 1 { continue }",
  "  break",
  "}",
  'repeat 2 { say "again" }',
  'while false { say "never" }',
  'say "Hello ${helper()}"',
  "helper()",
  "wait 1 s",
  'showButton "Continue"',
  'let answer = askText hint: "Name ${values.length}"',
  'let choice = askChoice first: "One", second: "Two"',
  "exit",
].join("\n");

const UNKNOWN_FIELD = "unknownField";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every plain object in a JSON plan with its validator path, visited without recursion. */
function planObjects(root: unknown): Array<{ path: string; value: Record<string, unknown> }> {
  const objects: Array<{ path: string; value: Record<string, unknown> }> = [];
  const pending: Array<{ path: string; value: unknown }> = [{ path: "$", value: root }];
  while (pending.length > 0) {
    const { path, value } = pending.pop()!;
    if (Array.isArray(value)) {
      value.forEach((item: unknown, index) =>
        pending.push({ path: `${path}[${index}]`, value: item }),
      );
    } else if (isRecord(value)) {
      objects.push({ path, value });
      for (const [key, nested] of Object.entries(value)) {
        pending.push({ path: `${path}.${key}`, value: nested });
      }
    }
  }
  return objects;
}

test("current-version plans reject an added field on each object shape of a compiled plan", () => {
  const compiled = compileSource(REPRESENTATIVE_SOURCE, { builtins: ["capture"] });
  // Each `capture(...)` answer comes from outside the script, so each place it reaches checks it when it runs; only the
  // body of `while false` never runs.
  assert.deepEqual(
    compiled.diagnostics.map((diagnostic) => `${diagnostic.severity} ${diagnostic.code}`),
    [
      "warning TSV041",
      "warning TSV043",
      ...Array<string>(7).fill("warning TSV041"),
      "warning TSV043",
      "warning TSV043",
      "warning TSV065",
    ],
  );
  const external: unknown = JSON.parse(JSON.stringify(compiled.plan));
  assert.deepEqual(validateInstructionPlan(external), { valid: true, errors: [] });

  const objects = planObjects(external);
  const instructionKinds = new Set(
    objects.flatMap(({ path, value }) =>
      /^\$\.instructions\[\d+\]$/u.test(path) ? [value.kind] : [],
    ),
  );
  // The source must keep reaching the shapes whose unknown-field rejection this test protects.
  for (const kind of [
    "declareGlobal",
    "declareSpeaker",
    "setDefaultSpeaker",
    "enterScope",
    "leaveScope",
    "declareBinding",
    "prepareReference",
    "validateAssignmentTarget",
    "assign",
    "validateCallReceiver",
    "evaluate",
    "jumpIfFalse",
    "jump",
    "loopStart",
    "loopControl",
    "storeTemporary",
    "clearTemporary",
    "clearTemporaries",
    "callFunction",
    "bindSuppliedParameter",
    "beginFunctionDefaults",
    "prepareParameterDefault",
    "bindDefaultParameter",
    "enterFunctionBody",
    "returnValue",
    "returnVoid",
    "say",
    "wait",
    "interaction",
    "exit",
  ]) {
    assert.ok(instructionKinds.has(kind), `representative plan lacks instruction ${kind}`);
  }
  const nestedKinds = new Set(
    objects.flatMap(({ path, value }) =>
      !/^\$\.instructions\[\d+\]$/u.test(path) && "span" in value ? [value.kind] : [],
    ),
  );
  for (const kind of [
    "literal",
    "identifier",
    "temporary",
    "preparedReference",
    "list",
    "set",
    "object",
    "dict",
    "template",
    "property",
    "index",
    "call",
    "unary",
    "binary",
    "range",
  ]) {
    assert.ok(nestedKinds.has(kind), `representative plan lacks expression ${kind}`);
  }

  const loopKinds = new Set(
    objects.flatMap(({ value }) => (value.kind === "loopStart" ? [value.loopKind] : [])),
  );
  assert.deepEqual([...loopKinds].sort(), ["for", "repeat", "while"]);

  // One object per shape (kind, loop kind, and its last two path fields) keeps the matrix small; source locations
  // already required exact keys before this rule.
  const shapes = new Map<string, { path: string; value: Record<string, unknown> }>();
  for (const object of objects) {
    if (/(span|Span)$/u.test(object.path)) continue;
    const fields = object.path
      .replace(/\[\d+\]/gu, "[]")
      .split(".")
      .slice(-2)
      .join(".");
    const shape = `${fields}:${String(object.value.kind)}:${String(object.value.loopKind)}`;
    if (!shapes.has(shape)) shapes.set(shape, object);
  }
  for (const { path, value } of shapes.values()) {
    // Validation captures its input, so the field is added and removed in place.
    value[UNKNOWN_FIELD] = 0;
    const errors = validateInstructionPlan(external).errors;
    delete value[UNKNOWN_FIELD];
    // Shapes whose validator already required exact keys report the object; the others name the field.
    assert.ok(
      errors.length === 1 &&
        errors[0]!.code === "TSC002" &&
        (errors[0]!.path === `${path}.${UNKNOWN_FIELD}` || errors[0]!.path === path),
      `${path}: ${JSON.stringify(errors)}`,
    );
  }

  // The compiler emits no group expression, but a current-version plan may contain one.
  const grouped = objects.find((object) => object.value.kind === "literal")!;
  const literal = { ...grouped.value };
  for (const key of Object.keys(literal)) delete grouped.value[key];
  Object.assign(grouped.value, { kind: "group", expression: literal, span: literal.span });
  assert.deepEqual(validateInstructionPlan(external).errors, []);
  grouped.value[UNKNOWN_FIELD] = 0;
  assert.deepEqual(
    validateInstructionPlan(external).errors.map((error) => [error.code, error.path]),
    [["TSC002", `${grouped.path}.${UNKNOWN_FIELD}`]],
  );
  for (const key of Object.keys(grouped.value)) delete grouped.value[key];
  Object.assign(grouped.value, literal);

  // Allowed fields are per kind: a field that another kind defines is still unknown here.
  for (const [kind, field, value] of [
    [
      "declareBinding",
      "condition",
      { kind: "literal", value: true, span: compiled.plan!.files[0]!.sourceSpan },
    ],
    ["literal", "name", "value"],
    ["assign", "placeType", { kind: "integer" }],
  ] as const) {
    const target = objects.find((object) => object.value.kind === kind);
    assert.ok(target !== undefined, kind);
    target.value[field] = value;
    const errors = validateInstructionPlan(external).errors;
    delete target.value[field];
    assert.deepEqual(
      errors.map((error) => [error.code, error.path]),
      [["TSC002", `${target.path}.${field}`]],
      kind,
    );
  }
});

test("plan validation rejects an own `__proto__` field at its path, and a newer revision's fields as its revision", () => {
  const plan = compileValidPlan('let value = "x"\nexit');
  const json = JSON.stringify(plan);
  for (const { field, mutate, code, path } of [
    {
      // JSON.parse creates an own `__proto__` field rather than changing the prototype.
      field: "prototype-named expression field",
      mutate: (text: string) =>
        text.replace('{"kind":"literal",', '{"__proto__":0,"kind":"literal",'),
      code: "TSC002",
      path: "$.instructions[0].value.__proto__",
    },
    {
      // Fields are defined per plan version, so a newer revision is unsupported rather than malformed.
      field: "newer revision with a new top-level field",
      mutate: (text: string) =>
        text.replace(
          `{"format":"${plan.format}","version":${plan.version},`,
          `{"${UNKNOWN_FIELD}":0,"format":"${plan.format}","version":${plan.version + 1},`,
        ),
      code: "TSC010",
      path: "$.version",
    },
  ]) {
    const malformed = mutate(json);
    assert.notEqual(malformed, json, field);
    const [first] = validateInstructionPlan(JSON.parse(malformed)).errors;
    assert.deepEqual({ code: first?.code, path: first?.path }, { code, path }, field);
  }
});
