import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { expressionPlanChildren } from "../../src/plan/expression-children.js";
import { instructionExpressions } from "../../src/plan/instruction-expressions.js";
import type { ExpressionPlan, InstructionPlan } from "../../src/plan/model.js";
import { planNames } from "../../src/plan/names.js";
import { regionSlots } from "../../src/plan/slot-order.js";
import type { FreshRuntimeOptions } from "../../src/runtime/snapshot/state.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import { checkNamesAgainstPlan } from "../helpers/plan-names-check.js";
import { expectedCalls } from "./expected-calls.js";
import { compiled, SHOWN, WRITTEN } from "./literals.js";
import { closing, Compared, type Expected, fault, says, wrongLines } from "./played.js";
import {
  EXIT,
  type RecordedCall,
  type RecordedConstant,
  recordProgram,
  Token,
} from "./recording-runtime.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The names the stage admits: a `let` of and an assignment to a top-level variable of `main.tease`, as a field of its
// activation record `a`, and a read of one, or of a global through `rt.global`. Each compiled program of the family is
// checked against `expectedCalls`, the names `planNames` resolves and the plan (`checkNamesAgainstPlan`), and played on
// generated code with what V30 gives it, or a `RECORDED` row's.

const HOST = { globals: ["hostValue"] };

/** The names family, by group: most programs end by showing their variables. */
function family(): ReadonlyMap<string, readonly string[]> {
  const groups = new Map<string, string[]>();
  const add = (group: string, source: string): void => {
    groups.set(group, [...(groups.get(group) ?? []), source]);
  };
  // Where an operand stands in each expression kind the stage admits; `X` is the variable read.
  const positions = [
    "(X)",
    "[X, (X)]",
    "set[X]",
    "{ a: X, b: [X][0] }",
    'dict{ k: X, ["j" + "k"]: (X) }',
    '"<${X}>"',
    "X == X",
    "not X",
    "+X",
    "-X",
    "X + X",
    "X - X",
    "X * 2",
    "X < X",
    "X is integer",
    "X is not string",
    "[X][0]",
    "[1, 2][X]",
    "dict{ k: 1 }[X]",
    "{ a: X }.a",
    "X.length",
    "(X) s",
    "(X) calendar days",
    "(X) deg",
    "X..3",
    "1..=X",
  ];
  for (const { kind, literal } of WRITTEN) {
    add("let", `let x = ${literal}\nsay x, instant\nexit`);
    add("let of a variable", `let x = ${literal}\nlet y = x\nsay y, instant\nsay x, instant\nexit`);
    add("assignment", `let x = ${literal}\nx = ${literal}\nsay x, instant\nexit`);
    add(
      "assignment of a variable",
      `let x = ${literal}\nlet y = ${literal}\ny = x\nsay y, instant\nsay x, instant\nexit`,
    );
    add("+=", `let x = ${literal}\nx += ${literal}\nsay x, instant\nexit`);
    add("-=", `let x = ${literal}\nx -= ${literal}\nsay x, instant\nexit`);
    for (const position of positions)
      add(
        `read ${kind}`,
        `let x = ${literal}\nsay ${position.replaceAll("X", "x")}, instant\nexit`,
      );
  }
  for (const source of [
    "say hostValue, instant\nexit",
    "let x = hostValue\nsay x, instant\nexit",
    "let x: integer = hostValue\nsay x, instant\nexit",
    "let x = 1\nx = hostValue\nsay x, instant\nexit",
    "let x: integer = 1\nx = hostValue\nsay x, instant\nexit",
    "let x = [hostValue, 1]\nsay x, instant\nexit",
    "let x = 1\nlet y = 2\nx = y\ny = x + y\nx += y\nsay [x, y], instant\nexit",
    // A copy of a list made before a `+=` on it stays as it was.
    "let a = [1]\nlet b = a\nb += [2]\nsay a, instant\nsay b, instant\nexit",
  ])
    add("other", source);
  return groups;
}

/** The names generated code reads, `get:<name>` or `global:<name>`, from the calls it made, sorted. */
function readsOf(calls: readonly RecordedCall[]): string[] {
  return calls
    .flatMap(({ entry, constant }) =>
      entry === "get"
        ? [`get:${String(constant)}`]
        : entry === "global"
          ? [`global:${String(nameOf(constant))}`]
          : [],
    )
    .sort();
}

/** The `name` of an entry's constant, or `null`. */
function nameOf(constant: RecordedConstant): RecordedConstant {
  if (constant === null || typeof constant !== "object") return null;
  return Object.entries(constant).find(([key]) => key === "name")?.[1] ?? null;
}

/** The names `planNames` resolves at each identifier of the plan, as `readsOf` writes them, sorted. */
function resolvedReads(plan: InstructionPlan): string[] {
  const names = planNames(plan);
  const reads: string[] = [];
  plan.instructions.forEach((instruction, index) => {
    const pending: ExpressionPlan[] = [...instructionExpressions(instruction)];
    while (pending.length > 0) {
      const expression = pending.pop()!;
      if (expression.kind !== "identifier") {
        pending.push(...expressionPlanChildren(expression));
        continue;
      }
      const target = names.readsAt(index).get(expression.name);
      assert.ok(target !== undefined, expression.name);
      reads.push(`${target.kind === "global" ? "global" : "get"}:${expression.name}`);
    }
  });
  return reads.sort();
}

test("each program of the names family makes the calls of its rows and reads the names planNames resolves", async (t) => {
  const counts: Record<string, number> = {};
  for (const [group, sources] of family())
    for (const source of sources) {
      const plan = compiled(source, HOST);
      if (plan === null) continue;
      counts[group] = (counts[group] ?? 0) + 1;
      let program;
      try {
        program = generateJavaScript(plan);
      } catch (error) {
        assert.fail(`${source}: ${String(error)}`);
      }
      const { calls, returned } = await recordProgram(program);
      assert.equal(returned, EXIT, source);
      assert.deepEqual(
        calls.map(({ entry, constant, place, values }) => ({ entry, constant, place, values })),
        expectedCalls(plan, program),
        source,
      );
      // The names read are those `planNames` resolves, which the static clauses check against the plan.
      assert.deepEqual(readsOf(calls), resolvedReads(plan), source);
      assert.deepEqual(checkNamesAgainstPlan(plan), [], source);
      // Main's root region has no frame slot: its variables are the activation record's.
      assert.deepEqual(regionSlots(plan, planNames(plan), { kind: "root", file: 0 }), [], source);
    }
  t.diagnostic(`compiled programs by group: ${JSON.stringify(counts)}`);
  for (const group of family().keys()) assert.ok((counts[group] ?? 0) > 0, group);
});

test("a copy of a list made before a += on it keeps the list: the join is stored, the copy's list never set again", async () => {
  const plan = compiled("let a = [1]\nlet b = a\nb += [2]\nsay a, instant\nexit")!;
  // The recording runtime's `appendField` returns `false`, so the join is stored.
  const { calls, bindings } = await recordProgram(generateJavaScript(plan), {
    appendField: [false],
  });
  const list = calls.find(({ entry }) => entry === "list")!.result;
  assert.ok(list instanceof Token);
  assert.equal(bindings.get("a"), list);
  const sets = calls.filter(({ entry }) => entry === "set").map(({ constant }) => constant);
  assert.deepEqual(sets, ["a", "b", "b"]);
  const join = calls.find(({ entry }) => entry === "binary")!;
  const stored = calls.filter(({ entry }) => entry === "set").at(-1)!;
  const copy = calls[calls.indexOf(stored) - 1]!;
  assert.equal(copy.entry, "copy");
  assert.deepEqual(copy.values, [join.result]);
  assert.deepEqual(stored.values, [copy.result]);
});

/** Fresh options whose host supplies `hostValue`, or nothing, and `others`. */
function host(
  hostValue?: SerializableRuntimeValue,
  others: Readonly<Record<string, SerializableRuntimeValue>> = {},
): FreshRuntimeOptions {
  return { seed: 7, globals: hostValue === undefined ? others : { ...others, hostValue } };
}

/** A play's lines, or its allowed plays, each whole. */
type Play = readonly Expected[] | { readonly oneOf: readonly (readonly Expected[])[] };

/** Where `source`'s play on generated code with `fresh` does not give `play`; else `null`. `plan` is `source`'s. */
async function wrongPlay(
  source: string,
  fresh: FreshRuntimeOptions,
  play: Play,
  plan = compiled(source, HOST)!,
): Promise<string | null> {
  const trace = playTrace({
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh,
    operations: [{ kind: "run" }],
  });
  const files = { "main.tease": source };
  const messages = ("oneOf" in play ? play.oneOf : [play]).map((each) =>
    wrongLines(trace, files, each),
  );
  return messages.includes(null) ? null : messages.join("; or ");
}

/** A play that says each of `texts` and ends at the closing `exit`. */
const saying = (...texts: string[]): Expected[] => [...says(...texts), closing()];

/**
 * What a read of `x` gives at each position of `family()` where a kind compiles, by kind, beside `SHOWN`'s
 * (V30 §4, §7, §8, §13, §16, §35, §40): arithmetic, `+` joining two values of one kind; `not`; `length`; angles;
 * durations and calendar durations; an index past the end (TSR025) and a missing key (TSR061). A value marked
 * `RECORDED` is what both engines show where V30 does not say: #3951's numbered case.
 */
const READS: Readonly<Record<string, Readonly<Record<string, string | Expected>>>> = {
  integer: {
    "+X": "3", // RECORDED: #3951, 4
    "-X": "-3",
    "X + X": "6",
    "X - X": "0",
    "X * 2": "6",
    "X < X": "false",
    "[1, 2][X]": fault("TSR025", "key", "[1, 2][«x»]"),
    "(X) s": "3 seconds",
    "(X) calendar days": "3 calendar days",
    "(X) deg": "3°",
    "X..3": "3..3", // RECORDED: #3951, 3
    "1..=X": "1..=3", // RECORDED: #3951, 3
  },
  number: {
    "+X": "2.5", // RECORDED: #3951, 4
    "-X": "-2.5", // RECORDED: #3951, 1
    "X + X": "5", // RECORDED: #3951, 1
    "X - X": "0", // RECORDED: #3951, 1
    "X * 2": "5", // RECORDED: #3951, 1
    "X < X": "false",
    "(X) s": "2.5 seconds",
    "(X) deg": "2.5°",
    "X..3": "2.5..3", // RECORDED: #3951, 3
    "1..=X": "1..=2.5", // RECORDED: #3951, 3
  },
  string: {
    "X + X": "abab",
    "X < X": "false",
    "dict{ k: 1 }[X]": fault("TSR061", "read", "dict{ k: 1 }[x]"),
    "X.length": "2",
  },
  boolean: { "not X": "false" },
  duration: {
    "+X": "2 seconds", // RECORDED: #3951, 4
    "-X": "-2 seconds",
    "X + X": "4 seconds",
    // V30 §35: a zero duration displays as `0 seconds`.
    "X - X": "0 seconds",
    "X * 2": "4 seconds",
    "X < X": "false",
  },
  calendarDuration: {
    "+X": "1 calendar month", // RECORDED: #3951, 4
    "-X": "-1 calendar month",
    "X + X": "2 calendar months",
    "X - X": "0 calendar days",
    "X * 2": "2 calendar months",
    "X < X": "false",
  },
  angle: {
    "+X": "90°", // RECORDED: #3951, 4
    "-X": "-90°",
    "X + X": "180°",
    "X - X": "0°",
    "X * 2": "180°",
    "X < X": "false",
  },
  list: { "X + X": "[1, 2, 1, 2]", "X.length": "2" },
  set: { "X.length": "2" },
  dict: { "X.length": "1" },
};

/** Each program of `family()` that compiles, with what V30 gives it, or a `RECORDED` row's; host `hostValue` is 1. */
function stated(): Map<string, Play> {
  const plays = new Map<string, Play>();
  const add = (source: string, play: Play): void => {
    assert.ok(!plays.has(source), source);
    plays.set(source, play);
  };
  for (const { kind, literal } of WRITTEN) {
    // V30 §16: in a collection's notation text is quoted, and every other written value shows as it does alone.
    const { said, nested } = SHOWN[kind]!;
    const reads = READS[kind] ?? {};
    // V30 §12: a `let` and an assignment store the value, and one of a variable stores a copy.
    add(`let x = ${literal}\nsay x, instant\nexit`, saying(said));
    add(`let x = ${literal}\nlet y = x\nsay y, instant\nsay x, instant\nexit`, saying(said, said));
    add(`let x = ${literal}\nx = ${literal}\nsay x, instant\nexit`, saying(said));
    add(
      `let x = ${literal}\nlet y = ${literal}\ny = x\nsay y, instant\nsay x, instant\nexit`,
      saying(said, said),
    );
    // `+=` and `-=` store what `+` and `-` give.
    for (const [operator, position] of [
      ["+=", "X + X"],
      ["-=", "X - X"],
    ] as const) {
      const value = reads[position];
      if (typeof value === "string")
        add(`let x = ${literal}\nx ${operator} ${literal}\nsay x, instant\nexit`, saying(value));
    }
    // The read at `X` is the `let` program above.
    const at: Record<string, Play | undefined> = {
      "(X)": saying(said),
      "[X][0]": saying(said),
      "{ a: X }.a": saying(said),
      "[X, (X)]": saying(`[${nested}, ${nested}]`),
      // V30 §16: a set shows like a list.
      "set[X]": saying(`[${nested}]`),
      "{ a: X, b: [X][0] }": saying(`{ a: ${nested}, b: ${nested} }`),
      'dict{ k: X, ["j" + "k"]: (X) }': saying(`dict{ "k": ${nested}, "jk": ${nested} }`),
      // V30 §8: `${...}` shows a value as alone; V30 §16: a list's shows one of its elements.
      '"<${X}>"': ["range", "set", "dict", "object"].includes(kind)
        ? undefined
        : kind === "list"
          ? { oneOf: [saying("<1>"), saying("<2>")] }
          : saying(`<${said}>`),
      // V30 §16 and V30 §5: a value equals itself.
      "X == X": saying("true"),
      // V30 §13: `is integer` holds for a whole number, which 2.5 is not; `is not string` for all but text.
      "X is integer": saying(String(kind === "integer")),
      "X is not string": saying(String(kind !== "string")),
      ...Object.fromEntries(
        Object.entries(reads).map(([position, value]) => [
          position,
          typeof value === "string" ? saying(value) : [value],
        ]),
      ),
    };
    for (const [position, play] of Object.entries(at))
      if (play !== undefined)
        add(`let x = ${literal}\nsay ${position.replaceAll("X", "x")}, instant\nexit`, play);
  }
  // V30 §12: a host value read into an untyped or a typed place, a chain of assignments, a copy kept as it was.
  add("say hostValue, instant\nexit", saying("1"));
  add("let x = hostValue\nsay x, instant\nexit", saying("1"));
  add("let x: integer = hostValue\nsay x, instant\nexit", saying("1"));
  add("let x = 1\nx = hostValue\nsay x, instant\nexit", saying("1"));
  add("let x: integer = 1\nx = hostValue\nsay x, instant\nexit", saying("1"));
  add("let x = [hostValue, 1]\nsay x, instant\nexit", saying("[1, 1]"));
  add(
    "let x = 1\nlet y = 2\nx = y\ny = x + y\nx += y\nsay [x, y], instant\nexit",
    saying("[6, 4]"),
  );
  add(
    "let a = [1]\nlet b = a\nb += [2]\nsay a, instant\nsay b, instant\nexit",
    saying("[1]", "[1, 2]"),
  );
  return plays;
}

test("programs of host values give on generated code what their rows state, host values named like a variable too", async () => {
  // The sessions supply host values: `hostValue`, and in the last four a value named `x`, which the compiler cannot
  // see, so each `let x` fails with TSR001 at its declaration (V30 §14: a name visible from an outer scope is not
  // declared again). In the last two its value fails too, with TSR058 or TSR006: which comes first V30 does not say, so
  // they hold what both engines give.
  const cases: readonly (readonly [string, FreshRuntimeOptions, readonly Expected[]])[] = [
    ["let x = hostValue\nlet y = x\ny = hostValue\nexit", host(1), [closing()]],
    ["let x = hostValue\nexit", host(), [fault("TSR006", "read", "hostValue")]],
    ["let x: integer = hostValue\nexit", host(3), [closing()]],
    // V30 §13: a value stored into a typed place is checked against its type.
    ["let x: integer = hostValue\nexit", host("a"), [fault("TSR058", "store", "hostValue")]],
    ["let x: integer = 1\nx = hostValue\nexit", host("a"), [fault("TSR058", "store", "hostValue")]],
    ["let x = 1\nlet y = x\nx = y\nexit", host(), [closing()]],
    ["let x = 1\nexit", host(undefined, { x: 0 }), [fault("TSR001", "declare", "let x = 1")]],
    [
      "let y = 2\nlet x = 1\nexit",
      host(undefined, { x: 0 }),
      [fault("TSR001", "declare", "let x = 1")],
    ],
    // RECORDED: #3949, which failure of a declaration comes first.
    [
      "let x: integer = hostValue\nexit",
      host("bad", { x: 0 }),
      [fault("TSR001", "declare", "let x: integer = hostValue")],
    ],
    // RECORDED: #3949, as the case before.
    [
      "let x: integer = hostValue\nexit",
      host(undefined, { x: 0 }),
      [fault("TSR001", "declare", "let x: integer = hostValue")],
    ],
  ];
  const compared = new Compared(cases.map((row) => [row, row[0]] as const));
  const wrong: string[] = [];
  for (const row of cases) {
    const [source, fresh, lines] = row;
    const message = await wrongPlay(source, fresh, lines);
    if (message !== null) wrong.push(`${source}: ${message}`);
    compared.add(row);
  }
  assert.deepEqual(wrong, []);
  // Each case as declared was credited once, where a comparison ran under its key (that the comparison played that
  // row's input is #3936's).
  assert.equal(compared.wrong(), null);
});

test("each compiled program of the names family gives on generated code what its row states", async (t) => {
  const plays = stated();
  const compared = new Compared([...plays.keys()].map((source) => [source, source] as const));
  const wrong: string[] = [];
  // A program the family holds in two groups is one play.
  for (const source of new Set([...family().values()].flat())) {
    const plan = compiled(source, HOST);
    if (plan === null) continue;
    const play = plays.get(source);
    if (play === undefined) {
      wrong.push(`${source}: no row`);
      continue;
    }
    const message = await wrongPlay(source, host(1), play, plan);
    if (message !== null) wrong.push(`${source}: ${message}`);
    compared.add(source);
  }
  t.diagnostic(`played ${plays.size} programs`);
  assert.deepEqual(wrong, []);
  // Each program as declared was credited once, where a comparison ran under its key (that the comparison played that
  // row's input is #3936's).
  assert.equal(compared.wrong(), null);
});
