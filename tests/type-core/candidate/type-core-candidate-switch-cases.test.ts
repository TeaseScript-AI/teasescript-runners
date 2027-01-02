import assert from "node:assert/strict";
import test from "node:test";

import { createSerializableList } from "../../../src/runtime/values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { MODES, compiledByLine } from "../../helpers/type-core-oracles.js";
import { conjunctionRows, judged } from "../../helpers/type-core-switch-conjunction.js";

// What a `switch`'s case knows on the candidate route (V30 §32), through the shared compile oracle.

const files = (source: string) => [{ path: "main.tease", source }];

/** A source's answer alike in the four modes: its diagnostics and checks, and its run with each host value. */
function compiled(
  source: string,
  ...values: SerializableRuntimeValue[]
): {
  readonly diagnostics: readonly string[];
  readonly checks: readonly string[];
  readonly runs: unknown[];
} {
  const each = MODES.map((mode) =>
    (values.length === 0 ? [undefined] : values).map((value) =>
      compiledByLine(
        files(source),
        mode,
        ["hostValue"],
        "refused",
        value === undefined ? {} : { hostValue: value },
      ),
    ),
  );
  for (const other of each.slice(1)) assert.deepEqual(other, each[0], "the four modes differ");
  const first = each[0]!;
  return {
    diagnostics: first[0]!.diagnostics,
    checks: first[0]!.checks,
    runs: values.length === 0 ? [] : first.map((one) => one.run),
  };
}

/** A store's integer check at a line, as the oracle spells it. */
const integerCheck = (line: number, place: string): string =>
  JSON.stringify({
    field: "typeCheck",
    path: "main.tease",
    line,
    type: "integer",
    place: `'${place}'`,
  });

test("V30 §32: a value case's literal gives no fact of its own, so a store of the switched value in it keeps its run-time check (#2674)", () => {
  const answer = compiled(
    'let w: integer = 0\nswitch hostValue {\n  case "text" {\n    w = hostValue\n  }\n}\nsay w\nexit\n',
    "text",
    1,
  );
  assert.deepEqual(answer, {
    diagnostics: ["main.tease:4 warning TSV041"],
    checks: [integerCheck(4, "w")],
    runs: [
      ["TSR058 at line 4", "failed"],
      ["say 0", "halted"],
    ],
  });
});

test('V30 §32, "the block of `case is T` knows the type `T`": a text case\'s store into an integer is a compile error (#2674)', () => {
  const answer = compiled(
    "let w: integer = 0\nswitch hostValue {\n  case is string {\n    w = hostValue\n  }\n}\nsay w\nexit\n",
  );
  assert.deepEqual(answer, { diagnostics: ["main.tease:4 error TSV041"], checks: [], runs: [] });
});

test('V30 §32, "Every later case and `default` know only what the cases above did not take": what the cases above leave, on a variable and on a stable path (#2674)', () => {
  const nullable = "let n: integer? = 1\nif hostValue == 1 {\n  n = null\n}\n";
  const box = "let box = {n: 1}\nif hostValue == 1 {\n  box.n = null\n}\n";
  // (each stores the subject into `integer` in the last block: host value 0 leaves it 1, host value 1 leaves it `null`)
  const proved = (said: string): unknown[] => [
    ["say 1", "halted"],
    [...(said === "" ? [] : [`say ${said}`]), "say 0", "halted"],
  ];
  // (a row's fourth part: the route's warnings on a case it decides never runs, where today's checker warns of nothing
  // or gives TSV046 on the test, #4934)
  const rows: readonly (readonly [string, string, string | unknown[], (readonly string[])?])[] = [
    ["default after case null", 'case null { say "none" }\n  default {', proved("none")],
    ["the first type case", "case is integer {", proved("")],
    ["a value case", "case 1 {", "error TSV041"],
    ["default after a type case", 'case is integer { say "i" }\n  default {', "error TSV041"],
    ["default after a negation", 'case is not integer { say "n" }\n  default {', proved("n")],
    [
      "two negations in a row",
      'case is not integer? { say "a" }\n  case is not integer { say "b" }\n  default {',
      proved("b"),
      ["7 warning TSV065"],
    ],
    [
      "a type case after a negation",
      'case is not integer { say "n" }\n  case is integer? {',
      proved("n"),
    ],
    [
      "a negation after a type case",
      'case is integer { say "i" }\n  case is not string {',
      "error TSV041",
    ],
  ];
  for (const [subject, before] of [
    ["n", nullable],
    ["box.n", box],
  ] as const)
    for (const [name, cases, expected, warnings = []] of rows) {
      const source = `${before}let k: integer = 0\nswitch ${subject} {\n  ${cases} k = ${subject} }\n}\nsay k\nexit\n`;
      const line = source.split("\n").length - 4;
      const error = typeof expected === "string";
      const answer = compiled(source, ...(error ? [] : [0, 1]));
      assert.deepEqual(
        answer,
        error
          ? { diagnostics: [`main.tease:${line} ${expected}`], checks: [], runs: [] }
          : {
              diagnostics: warnings.map((warning) => `main.tease:${warning}`),
              checks: [],
              runs: expected,
            },
        `${subject}: ${name}`,
      );
    }
});

/** A check's line. */
function lineOf(check: string): number {
  // EVIDENCE: each check is `compiledByLine`'s JSON of a `planCheckList` entry, which holds its line.
  return (JSON.parse(check) as { readonly line: number }).line;
}

/*
 * Arm k of `switch s` answers as `if not t1 and … and not t(k-1) and tk`, `default` as `not t1 and … and not tn`, or
 * is ahead of it and never behind, as `judged` compares (the table says what each kind compares and what it does
 * not). The rows: one of each kind and one that kills each mutant of the bar the product sees; the full product is
 * the evidence's, through the same helper.
 */
const SUITE_ROWS: readonly string[] = [
  "later: case is number, case is number; variable",
  "later: case 1, case is not list[integer?]; joined",
  "later: case 2..3, case 1; joined",
  "own: case null, 1, case 7; joined",
  "default: case is not integer, case is not number; variable",
  'later: case "t", case null; variable',
  "default: case is not integer, case is integer; variable",
  "default: case is not integer, case is string; variable",
  "default: case is not integer, case is list[integer?]; variable",
  "default: case is not number, case is string; variable",
  "default: case is not list[number], case 2..3; variable",
  "default: case is not list[integer?], case is not list[number]; variable",
  "default: case is not list[integer], case 2..3; variable",
  "default: case is not list[number], case is integer; variable",
  "default: case is not list[integer?], case is integer; variable",
  'default: case "t", case "t"; variable',
  'default: case "t", case 1; joined',
  "default: case is list[integer?], case null, 1; joined",
  "default: case is list, case null; joined",
  "default: case 2..3, case is not list[integer?]; joined",
  "default: case is not list[integer?], case 2..3; variable",
  "later: case 1, case 2..3; joined",
  "default: case 2..3, case 2..3; joined",
  'default: case "t", case 1; property',
  'default: case "t", case 1; element',
];

test("a `switch` arm answers as its conjunction does, or is ahead of it and never behind, checked by runs (#2674)", () => {
  const rows = conjunctionRows().filter((row) => SUITE_ROWS.includes(row.name));
  assert.equal(rows.length, SUITE_ROWS.length);
  const kinds = new Map<string, number>();
  const failures: string[] = [];
  for (const row of rows) {
    const { kind, failures: failed } = judged(row);
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    for (const failure of failed) failures.push(`${row.name}: ${failure}`);
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(Object.fromEntries([...kinds].sort(([a], [b]) => (a < b ? -1 : 1))), {
    "ahead, an error; no value of the domain reaches the conjunction's arm": 1,
    "ahead, no value of the domain reaches the arm; the conjunction's comparison errs (TSV043)": 1,
    "ahead, proved; the conjunction's comparison errs (TSV043)": 1,
    "ahead, warnings within the conjunction's codes and checks; the conjunction has no plan; the conjunction's comparison errs (TSV043)": 1,
    "ahead, warnings within the conjunction's codes and checks; the conjunction's comparison errs (TSV043)": 1,
    "ahead; the switch's run reaches no value, the conjunction has no plan": 1,
    "ahead; the switch's run reaches no value, the conjunction has no plan; the conjunction's comparison errs (TSV043)": 1,
    "case values that overlap (TSV048): the switch is refused, its read not compared": 1,
    "case values that overlap (TSV048): the switch is refused, its read not compared; the conjunction's comparison errs (TSV043)": 1,
    // (#3844, V30 §13: a conjunction's tests compose, so eight rows a switch was ahead on now answer equal)
    equal: 7,
    // (#5691: the case the route refused plans past its gate, with the errors the conjunction has)
    "equal, no plan on either side": 8,
    "equal, no plan on either side; the conjunction's comparison errs (TSV043)": 1,
  });
});

test("V30 §32: a `switch` whose subject a member the core does not read or a set operation's element leaves open, alone or beside outside data, reaches its first matching case or its default (#4318)", () => {
  const cases =
    'case 4..5 { say "range" }\ncase is number { say "number" }\ndefault { say "default" }';
  // (each host value and the case V30 §32 says it reaches: the first whose range holds it or whose type test passes)
  const reached: readonly (readonly [SerializableRuntimeValue, string])[] = [
    [4, "range"],
    [5, "number"],
    [null, "default"],
  ];
  for (const [declared, subject] of [
    ["let o = {first: hostValue}", "o.first"],
    ["let ys = [hostValue].union([])", "ys[0]"],
    ["let o = {first: null}", "o.first otherwise hostValue"],
  ]) {
    const source = `${declared}\nswitch ${subject} {\n${cases}\n}\nexit\n`;
    const answer = compiled(source, ...reached.map(([value]) => value));
    assert.deepEqual(
      answer.diagnostics.filter((diagnostic) => diagnostic.includes(" error ")),
      [],
      subject,
    );
    assert.deepEqual(
      answer.runs,
      reached.map(([, said]) => [`say ${said}`, "halted"]),
      subject,
    );
  }
});

test("V30 §32: what the cases above leave holds a list's element kinds too, at every depth, on a variable, a stable path and an element (#2674)", () => {
  // (their conjunction takes each step's form from the nearest test naming it: it gives this where that test's
  // element type is the narrower, and elsewhere once narrowings compose, #3530)
  const forms: readonly (readonly [string, string, string])[] = [
    ["is not list[number]", "is not list[integer]", "default"],
    ["is not list[integer]", "is not list[number]", "default"],
    ["is not list[number]", "is not list[integer]", "is list"],
    ["is not list[integer]", "is list[number]", ""],
    ["is not list[number]", "is not list[integer?]", "default"],
    ["is not list[integer?]", "is not list[number]", "default"],
    ["is not list[list[number]]", "is not list[list[integer]]", "default"],
  ];
  for (const [declared, subject, element] of [
    ["let xs = hostValue", "xs", "xs[0]"],
    ["let box = {xs: hostValue}", "box.xs", "box.xs[0]"],
    ["let rows = [hostValue]", "rows[0]", "rows[0][0]"],
  ] as const)
    for (const [first, second, third] of forms) {
      const deep = first.includes("list[list[");
      const read = `repeat ${element}${deep ? "[0]" : ""} { say "r" }`;
      const last =
        third === "default"
          ? `default { ${read} }`
          : third === ""
            ? ""
            : `case ${third} { ${read} }`;
      const source = `${declared}\nswitch ${subject} {\n  case ${first} {}\n  case ${second} { ${third === "" ? read : ""} }\n  ${last}\n}\nexit\n`;
      const list = createSerializableList([2]);
      const given = deep ? createSerializableList([list]) : list;
      const { checks, ...answer } = compiled(source, given);
      // (no check at the read; a stable path's object is checked where it is declared, not by the cases)
      const line = source.split("\n").findIndex((text) => text.includes(read)) + 1;
      assert.deepEqual(
        checks.filter((check) => lineOf(check) === line),
        [],
        `${subject}: ${first}, ${second}, ${third}`,
      );
      assert.deepEqual(
        checks.filter((check) => lineOf(check) !== line),
        subject === "box.xs"
          ? [
              JSON.stringify({
                field: "typeCheck",
                path: "main.tease",
                line: 1,
                type: "{}",
                place: "'box'",
              }),
            ]
          : [],
      );
      assert.deepEqual(
        answer,
        { diagnostics: [], runs: [["say r", "say r", "halted"]] },
        `${subject}: ${first}, ${second}, ${third}`,
      );
    }
});

test("V30 §32: a value case does not narrow the switched value for a `switch` inside it (#2674)", () => {
  const answer = compiled(
    'let s = hostValue\nswitch s {\n  case 1 {\n    switch s {\n      case "a" {\n        say "a"\n      }\n      default {\n        say "other"\n      }\n    }\n  }\n}\nexit\n',
    1,
  );
  assert.deepEqual(answer, { diagnostics: [], checks: [], runs: [["say other", "halted"]] });
});

test("a type case that removes nothing leaves the identity form, so an enclosing test's proof holds below it as in its conjunction (#2674, #3530, #3844)", () => {
  const before =
    "let n: integer? = 1\nif hostValue == 1 { n = null }\nlet k: integer = 0\nif n is integer {\n";
  // (each pair shares its lines: the store stands on line 8 in both)
  for (const [name, mine, theirs] of [
    [
      "after a positive collection case",
      "switch n {\ncase is list[integer] {}\ndefault {\nk = n\n}\n}",
      "if not (n is list[integer]) {\n\n\nk = n\n}",
    ],
    [
      "an empty negation's own arm",
      "switch n {\ncase is not list[integer] {\n\nk = n\n}\n}",
      "if n is not list[integer] {\n\n\nk = n\n}",
    ],
  ] as const) {
    const answer = (body: string) => compiled(`${before}${body}\n}\nsay k\nexit\n`, 0, 1);
    const a = answer(mine);
    assert.deepEqual(a, answer(theirs), name);
    // (#3844, V30 §13: a test that removes nothing leaves the enclosing `n is integer`'s proof, so `k = n` fits)
    assert.deepEqual(a.diagnostics, [], name);
  }
});

/** The core's work for a source (`WorkLedger.total`). */
const work = (source: string): number => analyseCore(coreRequest(files(source))!).budget.total;

test("a `switch`'s own work is linear in its cases and the values they list, and for these shapes (a subject that is no path; a stable path under a negation; positive and scalar type cases) the index's sorted lists grow as cases times their logarithm (#2674)", () => {
  const cases = (width: number, each: (i: number) => string): string =>
    Array.from({ length: width }, (_, i) => each(i)).join("\n");
  const negation = (depth: number): string =>
    `case is not ${"list[".repeat(depth)}integer${"]".repeat(depth)} {}`;
  const grid = (shape: (depth: number, width: number) => string): number[][] =>
    [10, 20, 30].map((width) => [10, 20, 30].map((depth) => work(shape(depth, width))));
  // (no path: the tail a negation leaves is shared, so depth and width add alike across this grid)
  const free = grid(
    (depth, width) =>
      `switch [hostValue] {\n${negation(depth)}\n${cases(width, (i) => (i % 2 === 0 ? "case is not list {}" : "case is integer {}"))}\n}\nexit\n`,
  );
  for (const row of free)
    assert.deepEqual(
      [row[1]! - row[0]!, row[2]! - row[1]!],
      [free[0]![1]! - free[0]![0]!, free[0]![1]! - free[0]![0]!],
    );
  // (a stable path read in each arm: each arm defines each step the negation leaves, a constant each, and each
  // location's entries are sorted, the sweep below)
  const path = grid(
    (depth, width) =>
      `let n = hostValue\nswitch n {\n${negation(depth)}\n${cases(width, (i) => `case ${i} { let e${i} = n[0] }`)}\n}\nexit\n`,
  );
  const wider = (depth: number): number[] => [
    path[1]![depth]! - path[0]![depth]!,
    path[2]![depth]! - path[1]![depth]!,
  ];
  for (const depth of [0, 1, 2])
    assert.ok(wider(depth)[1]! <= wider(depth)[0]!, `wider at depth ${depth}: ${wider(depth)}`);
  assert.ok(
    wider(2)[0]! - wider(1)[0]! <= wider(1)[0]! - wider(0)[0]!,
    "the product grows faster than depth",
  );
  // (in depth alone, on this grid's fixture, the faster term is the locations' text of one tested path, which an `if`
  // has as well, #3561)
  const single = [10, 20, 30].map((depth) =>
    work(
      `let n = hostValue\nif n is ${"list[".repeat(depth)}integer${"]".repeat(depth)} {\nlet e = n[0]\n}\nexit\n`,
    ),
  );
  for (const row of path)
    assert.equal(row[2]! - 2 * row[1]! + row[0]!, single[2]! - 2 * single[1]! + single[0]!);
  // (one shallow read, the other arms empty: each inherited depth's location sorts its entries, one per arm, so at a
  // fixed depth the work a negation's depth adds grows no faster than cases times their logarithm, #3556)
  const widths = [64, 128, 256, 512];
  const added = widths.map((width) => {
    const shallow = (depth: number): string =>
      `let n = hostValue\nswitch n {\n${negation(depth)}\n${cases(width, (i) => (i === 0 ? "case 0 { let e = n[0] }" : `case ${i} {}`))}\n}\nexit\n`;
    return work(shallow(30)) - work(shallow(1));
  });
  for (const [index, width] of widths.slice(0, -1).entries()) {
    const bound = (2 * Math.ceil(Math.log2(2 * width))) / Math.ceil(Math.log2(width));
    assert.ok(
      added[index + 1]! <= added[index]! * bound,
      `${width} to ${2 * width} cases: ${added}`,
    );
  }
  // (positive cases only, one read: each case's own element chain is a definition per depth, sorted with its
  // location's entries, so in width that grows no faster than cases times their logarithm, and in depth as an `if`'s)
  const positive = (width: number, depth: number): string =>
    `let n = hostValue\nswitch n {\n${cases(width, (i) => `case is ${"list[".repeat(depth)}integer${"]".repeat(depth)} ${i === 0 ? "{ let e = n[0] }" : "{}"}`)}\n}\nexit\n`;
  const own = widths.map((width) => work(positive(width, 30)) - work(positive(width, 1)));
  for (const [index, width] of widths.slice(0, -1).entries()) {
    const bound = (2 * Math.ceil(Math.log2(2 * width))) / Math.ceil(Math.log2(width));
    assert.ok(own[index + 1]! <= own[index]! * bound, `positive, ${width} to ${2 * width}: ${own}`);
  }
  const deep = [10, 20, 30].map((depth) => work(positive(20, depth)));
  assert.equal(deep[2]! - 2 * deep[1]! + deep[0]!, single[2]! - 2 * single[1]! + single[0]!);
  // (scalar type cases on a property, no read: each defines the root location once; that location's entries and the
  // branches each guards are sorted, two sorts, so beside value cases `indexSteps` stay within twice cases times log)
  const index = (source: string): number =>
    analyseCore(coreRequest(files(source))!).budget.counts.get("indexSteps") ?? 0;
  const root = (width: number, head: (i: number) => string): string =>
    `let box = {n: hostValue}\nswitch box.n {\n${cases(width, (i) => `case ${head(i)} {}`)}\n}\nexit\n`;
  for (const width of widths) {
    const positive = root(width, () => "is integer");
    const typed = index(positive) - index(root(width, (i) => `${i}`));
    // (and one charge per positive type test the source holds, where landing discovery seeds its search, #5004)
    const seeds = positive.split(" is integer ").length - 1;
    assert.ok(
      typed <= 2 * width * Math.ceil(Math.log2(width)) + seeds,
      `root, ${width} cases: ${typed}`,
    );
  }
  // (one case listing `m` values: the walk over a case's values and its flow, a constant per value)
  const listed = [8, 32, 128].map((m) =>
    index(
      `let box = {n: hostValue}\nswitch box.n {\ncase ${cases(m, (i) => `${i}`).replaceAll("\n", ", ")} {}\n}\nexit\n`,
    ),
  );
  assert.equal((listed[2]! - listed[1]!) / 96, (listed[1]! - listed[0]!) / 24, `values: ${listed}`);
});
