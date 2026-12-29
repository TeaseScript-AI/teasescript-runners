import assert from "node:assert/strict";
import type { ProgramTable } from "../../../src/compiler/javascript/places.js";
import { planLabel } from "../../../src/operand-labels.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";
import {
  compareModule,
  ending,
  facts,
  first,
  host,
  program,
  say,
  sourceOf,
} from "./hand-written.js";

// `repeatCount` and `forSource` in hand-written generated code, each play checked against its expected row (recorded
// once from the interpreter): each program's loop shows its body's values in `say`s, so the rounds, their values and the
// failures (code, message, span) are in the row.

const test = expectedTest(import.meta.url);

/** The failure of each play so far, by its program's source and fresh options. */
const failures = new Map<string, { readonly code: string; readonly message: string } | null>();

/** The play of `module`, its failure kept for `failureOf`: its ending. */
async function played(
  plan: InstructionPlan,
  table: ProgramTable,
  module: string,
  constants: readonly unknown[],
  fresh: FreshRuntimeOptions = { seed: 7 },
): Promise<string> {
  const trace = await compareModule(plan, table, module, constants, fresh);
  failures.set(`${sourceOf(plan)}\n${JSON.stringify(fresh)}`, trace.failure);
  return ending(trace);
}

/** The failure of the play, made before, of `source` with the host's `value`. */
function failureOf(source: string, value: SerializableRuntimeValue) {
  const key = `${source}\n${JSON.stringify(host(value))}`;
  assert.ok(failures.has(key), "the play was made before");
  return failures.get(key) ?? null;
}

/**
 * A loop's program, which compiles with the `warnings` named: its plan and table, the loop's expression and place, and
 * the place of `exit`.
 */
function loop(source: string, warnings: readonly string[] = []) {
  const { plan, table } = program(source, undefined, warnings);
  const { index, instruction } = first(plan, "loopStart");
  return {
    plan,
    table,
    loop: instruction,
    expression: instruction.expression,
    at: table.place(index, instruction.expression.span),
    index,
    exit: `return rt.exit(null, ${table.place(first(plan, "exit").index)});`,
  };
}

const REPEAT = 'repeat hostValue {\n  say "r", instant\n}\nexit';

test("a repeat count runs its rounds as today's, and one that is no count fails as today's, its label in the message", async () => {
  const { plan, table, expression, at, exit } = loop(REPEAT, ["TSV011"]);
  const body = say(plan, table, 0, '"r"', 2);
  const module = [
    `const n = rt.repeatCount(K[1], ${at}, rt.global(K[0], ${at}));`,
    `for (let i = 0; i < n; i += 1) ${body.code}`,
    exit,
  ].join(" ");
  const constants = [{ name: "hostValue" }, { label: planLabel(expression, plan) }, body.constant];
  const run = async (value: SerializableRuntimeValue) =>
    await played(plan, table, module, constants, host(value));
  for (const value of [3, 0]) assert.equal(await run(value), "halted", String(value));
  const failing: SerializableRuntimeValue[] = [
    2.5,
    -1,
    2 ** 53,
    "3",
    "-3",
    "1e400",
    "three",
    null,
    true,
    { kind: "list", items: [1] },
  ];
  for (const value of failing) assert.equal(await run(value), "failed", JSON.stringify(value));
});

test("a repeat count the source spells by no label fails as today's", async () => {
  const { plan, table, expression, at, index, exit } = loop(
    'repeat hostValue * 1 {\n  say "r", instant\n}\nexit',
    ["TSV043", "TSV011"],
  );
  assert.ok(expression.kind === "binary" && planLabel(expression, plan) === null);
  const body = say(plan, table, 0, '"r"', 3);
  const operator = {
    operator: "*",
    left: facts(plan, table, index, expression.left),
    right: facts(plan, table, index, expression.right),
  };
  const module = [
    `const v = rt.binary(K[1], ${at}, rt.global(K[0], ${operator.left.place}), 1);`,
    `const n = rt.repeatCount(K[2], ${at}, v);`,
    `for (let i = 0; i < n; i += 1) ${body.code}`,
    exit,
  ].join(" ");
  const constants = [{ name: "hostValue" }, operator, { label: null }, body.constant];
  for (const value of [2.5, -1])
    assert.equal(
      await played(plan, table, module, constants, host(value)),
      "failed",
      String(value),
    );
  assert.equal(await played(plan, table, module, constants, host(2)), "halted");
});

const FOR = "for x in hostValue {\n  say x, instant\n}\nexit";
const PAIR = "for k, v in hostValue {\n  say k, instant\n  say v, instant\n}\nexit";

/** Generated code for `for <variable> in hostValue` that shows each round's variable, or with a value variable both. */
function forOverHost(pair: boolean) {
  const source = pair ? PAIR : FOR;
  // A source from outside the script gets the warning of its check when the loop starts (V30 §13).
  const { plan, table, loop: start, expression, at, exit } = loop(source, ["TSV012"]);
  assert.ok(start.loopKind === "for");
  const constants: unknown[] = [
    { name: "hostValue" },
    {
      label: planLabel(expression, plan),
      variable: start.variable,
      valueVariable: start.valueVariable ?? null,
    },
  ];
  const shows = pair
    ? [say(plan, table, 0, "k", 2), say(plan, table, 1, "v", 3)]
    : [say(plan, table, 0, "x", 2)];
  constants.push(...shows.map((shown) => shown.constant));
  const round = pair
    ? `const k = s.items[2 * i]; const v = s.items[2 * i + 1]; ${shows.map((shown) => shown.code).join(" ")}`
    : `const x = s.items === null ? s.start + i : s.items[i]; ${shows[0]!.code}`;
  const module = [
    `const s = rt.forSource(K[1], ${at}, rt.global(K[0], ${at}));`,
    `for (let i = 0; i < s.length; i += 1) { ${round} }`,
    exit,
  ].join(" ");
  return async (value: SerializableRuntimeValue) =>
    await played(plan, table, module, constants, host(value));
}

const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const range = (start: number, end: number, inclusive = true): SerializableRuntimeValue => ({
  kind: "range",
  start,
  end,
  inclusive,
});
const dict: SerializableRuntimeValue = {
  kind: "dict",
  entries: [
    { key: "a", value: list(1) },
    { key: "b", value: 2 },
  ],
};

test("a for loop goes through what today's does, round by round, and fails where today's does", async () => {
  const run = forOverHost(false);
  const going: SerializableRuntimeValue[] = [
    list(1, "a", list(2)),
    list(),
    { kind: "set", items: [3, list(4)] },
    dict,
    range(1, 3),
    range(-2, 1, false),
    range(5, 1),
  ];
  for (const value of going) assert.equal(await run(value), "halted", JSON.stringify(value));
  const failing: SerializableRuntimeValue[] = [
    3,
    null,
    "abc",
    true,
    { kind: "object", properties: [{ name: "a", value: 1 }] },
    range(1.5, 3),
    range(0, 1e300),
    range(0, 2 ** 53),
  ];
  for (const value of failing) assert.equal(await run(value), "failed", JSON.stringify(value));
  assert.deepEqual(failureOf(FOR, 3), {
    code: "TSR044",
    message:
      "A 'for' loop goes through a list, set, dict, or range, but 'hostValue' is 3. To count up to it, write a range, such as '1..=hostValue'.",
  });
});

test("a for loop with a value variable goes through a dict's entries as today's, and fails first for anything else", async () => {
  const run = forOverHost(true);
  assert.equal(await run(dict), "halted");
  assert.equal(await run({ kind: "dict", entries: [] }), "halted");
  // A list, a set, and a range it could not count either: the pair's rule comes first.
  const failing: SerializableRuntimeValue[] = [
    list(1),
    { kind: "set", items: [1] },
    range(1.5, 3),
    3,
    null,
  ];
  for (const value of failing) assert.equal(await run(value), "failed", JSON.stringify(value));
  // The pair's rule, before the range's, whose bound is no whole number.
  assert.equal(failureOf(PAIR, range(1.5, 3))?.code, "TSR044");
  assert.match(
    failureOf(PAIR, list(1))?.message ?? "",
    /^'for k, v' goes through the keys and values of a dict, but 'hostValue' is .* Go through a list with one variable, such as 'for k in hostValue'\.$/u,
  );
});

test("a range's bound fails before the loop's check, and a range it cannot count after it", async () => {
  const { plan, table, expression, at, index, exit } = loop(
    "for x in 1..=hostValue {\n  say x, instant\n}\nexit",
    ["TSV010"],
  );
  assert.ok(expression.kind === "range");
  const bounds = {
    inclusive: true,
    start: facts(plan, table, index, expression.start),
    end: facts(plan, table, index, expression.end),
  };
  const shown = say(plan, table, 0, "x", 3);
  const module = [
    `const a = rt.rangeStart(K[1], ${at}, 1);`,
    `const r = rt.range(K[1], ${at}, a, rt.global(K[0], ${bounds.end.place}));`,
    `const s = rt.forSource(K[2], ${at}, r);`,
    `for (let i = 0; i < s.length; i += 1) { const x = s.start + i; ${shown.code} }`,
    exit,
  ].join(" ");
  const constants = [
    { name: "hostValue" },
    bounds,
    { label: planLabel(expression, plan), variable: "x", valueVariable: null },
    shown.constant,
  ];
  const run = async (value: SerializableRuntimeValue) =>
    await played(plan, table, module, constants, host(value));
  assert.equal(await run(3), "halted");
  assert.equal(await run(0), "halted");
  for (const value of ["a", null, 2.5, 1e300])
    assert.equal(await run(value), "failed", JSON.stringify(value));
  const source = "for x in 1..=hostValue {\n  say x, instant\n}\nexit";
  assert.equal(failureOf(source, "a")?.code, "TSR027");
  assert.equal(failureOf(source, 2.5)?.code, "TSR045");
});

test("a for loop goes through its source as it was when it started, each round's value its own", async () => {
  // The body changes the list it goes through, which no later round sees, and then its round's value, which the list
  // does not see.
  const lists = loop(
    "let xs = [[1], [2]]\nfor x in xs {\n  xs[1][0] = 9\n  say x, instant\n  x[0] = 5\n}\nsay xs, instant\nexit",
  );
  const inner = say(lists.plan, lists.table, 0, "x", 1);
  const after = say(lists.plan, lists.table, 1, "xs", 2);
  const listModule = [
    "const xs = [[1], [2]];",
    `const s = rt.forSource(K[0], ${lists.at}, xs);`,
    `for (let i = 0; i < s.length; i += 1) { const x = s.items[i]; xs[1][0] = 9; ${inner.code} x[0] = 5; }`,
    after.code,
    lists.exit,
  ].join(" ");
  const listConstants = [
    { label: "xs", variable: "x", valueVariable: null },
    inner.constant,
    after.constant,
  ];
  assert.equal(await played(lists.plan, lists.table, listModule, listConstants), "halted");
  // A dict's keys are those it had when the loop started, and a round's value is a copy.
  const dicts = loop(
    'let d = dict{ a: [1], b: [2] }\nfor k, v in d {\n  d["c"] = [3]\n  v[0] = 7\n  say k, instant\n}\nsay d, instant\nexit',
  );
  const key = say(dicts.plan, dicts.table, 0, "k", 1);
  const whole = say(dicts.plan, dicts.table, 1, "d", 2);
  const dictModule = [
    "const d = rt.dict(null, 0, ['a', [1], 'b', [2]]);",
    `const s = rt.forSource(K[0], ${dicts.at}, d);`,
    "for (let i = 0; i < s.length; i += 1) {",
    `const k = s.items[2 * i]; const v = s.items[2 * i + 1]; d.entries.set('c', [3]); v[0] = 7; ${key.code} }`,
    whole.code,
    dicts.exit,
  ].join(" ");
  const dictConstants = [
    { label: "d", variable: "k", valueVariable: "v" },
    key.constant,
    whole.constant,
  ];
  assert.equal(await played(dicts.plan, dicts.table, dictModule, dictConstants), "halted");
  // A set's members, and a dict's keys with one variable, are those it had when the loop started.
  const sets = loop(
    "let s = set[[1], [2]]\nfor x in s {\n  s.add([3])\n  say x, instant\n  x[0] = 5\n}\nsay s, instant\nexit",
  );
  const member = say(sets.plan, sets.table, 0, "x", 1);
  const set = say(sets.plan, sets.table, 1, "s", 2);
  const setModule = [
    "const s = rt.set(null, 0, [[1], [2]]);",
    `const src = rt.forSource(K[0], ${sets.at}, s);`,
    `for (let i = 0; i < src.length; i += 1) { const x = src.items[i]; s.add([3]); ${member.code} x[0] = 5; }`,
    set.code,
    sets.exit,
  ].join(" ");
  const setConstants = [
    { label: "s", variable: "x", valueVariable: null },
    member.constant,
    set.constant,
  ];
  assert.equal(await played(sets.plan, sets.table, setModule, setConstants), "halted");
  const keys = loop('let d = dict{ a: 1 }\nfor k in d {\n  d["b"] = 2\n  say k, instant\n}\nexit');
  const shownKey = say(keys.plan, keys.table, 0, "k", 1);
  const keysModule = [
    "const d = rt.dict(null, 0, ['a', 1]);",
    `const s = rt.forSource(K[0], ${keys.at}, d);`,
    `for (let i = 0; i < s.length; i += 1) { const k = s.items[i]; d.entries.set('b', 2); ${shownKey.code} }`,
    keys.exit,
  ].join(" ");
  const keysConstants = [{ label: "d", variable: "k", valueVariable: null }, shownKey.constant];
  assert.equal(await played(keys.plan, keys.table, keysModule, keysConstants), "halted");
});

test("a range of 2^31 rounds costs its loop's start nothing: no number of it is made before its round", async () => {
  const { plan, table, expression, at, index, exit } = loop(
    "for x in 0..hostValue {\n  say x, instant\n  break\n}\nexit",
    ["TSV010"],
  );
  assert.ok(expression.kind === "range");
  const bounds = {
    inclusive: false,
    start: facts(plan, table, index, expression.start),
    end: facts(plan, table, index, expression.end),
  };
  const shown = say(plan, table, 0, "x", 3);
  const module = [
    `const r = rt.range(K[1], ${at}, rt.rangeStart(K[1], ${at}, 0), rt.global(K[0], ${bounds.end.place}));`,
    `const s = rt.forSource(K[2], ${at}, r);`,
    `for (let i = 0; i < s.length; i += 1) { const x = s.start + i; ${shown.code} break; }`,
    exit,
  ].join(" ");
  const constants = [
    { name: "hostValue" },
    bounds,
    { label: planLabel(expression, plan), variable: "x", valueVariable: null },
    shown.constant,
  ];
  assert.equal(await played(plan, table, module, constants, host(2 ** 31)), "halted");
});
