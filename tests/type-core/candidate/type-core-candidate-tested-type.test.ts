// A place a tested outside value decides takes the tested type, on the candidate route, source to runtime (#3844).

import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type {
  SerializableRuntimeList,
  SerializableRuntimeObject,
  SerializableRuntimeValue,
} from "../../../src/values/value-shapes.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { OPTIONS, candidate, checksOf } from "../../helpers/type-core/type-core-candidate-setup.js";
import { readFixture } from "../../helpers/type-core/type-core-fixture.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { runGlobals } from "../../helpers/type-core-route.js";
import { emittedBuild } from "../../helpers/type-core/emitted-build.js";

/*
 * Each row's plan and runs on the candidate route, in the four held modes, against what V30 §§12–13 and ADR 0021 rules
 * 1.1, 1.3 and 5.1 give: the checks by line and type (a check without one by its field), and each run's end, a failure
 * by its code and line or the texts said. Values are tagged as the runtime takes them (`value-shapes.ts`).
 */

interface Row {
  readonly name: string;
  readonly source: string;
  readonly globals?: readonly string[];
  readonly runs: readonly Readonly<Record<string, SerializableRuntimeValue>>[];
  /** Where absent, the checks are not asserted: which store stops a value, only that one does (`ends`). */
  readonly checks?: readonly string[];
  /** Each run's end; `failed CODE before line N` takes a failure with that code on any earlier line. */
  readonly ends: readonly string[];
}

const object = (
  properties: Readonly<Record<string, SerializableRuntimeValue>>,
): SerializableRuntimeObject => ({
  kind: "object",
  properties: Object.entries(properties).map(([name, value]) => ({ name, value })),
});
const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeList => ({
  kind: "list",
  items,
});

/** A run's end as `expected` names it: `failed CODE line N`, or `said A, B` (`said` alone for none). */
function endOf(source: string, ran: ReturnType<typeof runGlobals>, expected: string): string {
  if (ran.status !== "failed")
    return `said ${ran.said.map((said) => said.text).join(", ")}`.trimEnd();
  const [code, span] = ran.failure!.split("@");
  const line = source.slice(0, Number(span!.split(":")[0])).split("\n").length;
  const before = /^failed (\w+) before line (\d+)$/.exec(expected);
  if (before !== null && before[1] === code && line < Number(before[2])) return expected;
  return `failed ${code} line ${line}`;
}

/** Each mode's departures of a row's plan and runs from the row. */
function failures(rows: readonly Row[]): string[] {
  return rows.flatMap((row) =>
    HELD_MODES.flatMap((mode) => {
      const at = `${row.name} [${mode.name}]`;
      const files = [{ path: "main.tease", source: row.source }];
      const { plan } = mode.run(() => publishedRoute(files, row.globals ?? ["w", "v"]));
      if (plan === null || plan === "outside") return [`${at}: no plan: ${plan ?? "an error"}`];
      const found: string[] = [];
      const checks = planCheckList(plan).map(
        (check) => `${check.line} ${check.type ?? check.field}`,
      );
      if (row.checks !== undefined && JSON.stringify(checks) !== JSON.stringify(row.checks))
        found.push(`${at}: checks ${JSON.stringify(checks)}`);
      const ends = row.runs.map((globals, index) =>
        endOf(row.source, runGlobals(plan, globals), row.ends[index] ?? ""),
      );
      if (JSON.stringify(ends) !== JSON.stringify(row.ends))
        found.push(`${at}: runs ${JSON.stringify(ends)}`);
      return found;
    }),
  );
}

/** A source whose one store proved incompatible is TSV041 at that line, with no plan, in every held mode. */
function assertIncompatible(source: string, line: number): void {
  for (const mode of HELD_MODES) {
    const compiled = mode.run(() => candidate(source));
    assert.equal(compiled.plan, null, mode.name);
    assert.deepEqual(
      compiled.diagnostics.map((d) => `${d.code} ${d.severity} line ${d.span.start.line + 1}`),
      [`TSV041 error line ${line}`],
      mode.name,
    );
  }
}

const OUTSIDE = [
  { w: "seed", v: 2 },
  { w: "seed", v: "fit" },
];

test("a tested outside value gives a copy of it the tested type, so a later outside store into the copy is checked", () => {
  const rows: Row[] = [
    {
      // (a null test after a type test keeps the type's proof: V30 §13's tests compose)
      name: "type test, then null test",
      source: "let s = w\nif s is string and s != null {\nlet x = s\nx = v\nsay x\n}\nexit\n",
      runs: OUTSIDE,
      checks: ["4 string"],
      ends: ["failed TSR058 line 4", "said fit"],
    },
    {
      name: "a null test nested in a type test",
      source: "let s = w\nif s is string {\nif s != null {\nlet x = s\nx = v\nsay x\n}\n}\nexit\n",
      runs: OUTSIDE,
      checks: ["5 string"],
      ends: ["failed TSR058 line 5", "said fit"],
    },
    {
      // (the copy of a whole record whose member a test proved: its later whole store is checked at the member too)
      name: "a whole copy of a record with a tested member",
      source: "let a = {p: w, clean: 1}\nif a.p is string {\nlet b = a\nb = v\nsay b.p\n}\nexit\n",
      runs: [
        { w: "seed", v: object({ p: 2, clean: 1 }) },
        { w: "seed", v: object({ p: "fit", clean: 1 }) },
      ],
      checks: ["4 {p: string, clean: integer}"],
      ends: ["failed TSR058 line 4", "said fit"],
    },
    {
      // (V30 §12: the type the tested store decides holds also before it, at the earlier outside store)
      name: "an outside store before the deciding tested store",
      source: "let s = w\nif s is string {\nlet x = v\nx = s\nx = v\nsay x\n}\nexit\n",
      runs: OUTSIDE,
      checks: ["3 string", "5 string"],
      ends: ["failed TSR058 line 3", "said fit"],
    },
    {
      // (a copy of a whole outside value made under a test of its member: the member's read below the copy)
      name: "a member of a copy of a whole outside value",
      source:
        "let seed = w\nif seed.b is string {\nlet p = seed\nlet m = p.b\nm = v\nsay m\n}\nexit\n",
      runs: [
        { w: object({ a: 2, b: "s" }), v: 1 },
        { w: object({ a: 2, b: "s" }), v: "t" },
      ],
      checks: ["5 string"],
      ends: ["failed TSR058 line 5", "said t"],
    },
    {
      // (a place copied under tests of different paths: each path proved only where every store into it proves it)
      name: "copies of a literal under tests of different paths",
      source:
        'let seed = {a: w, b: v}\nif seed.b is string {\nlet p = seed\nif seed.a is string { p = seed }\nlet n = "x"\nn = p.a\nsay n\n}\nexit\n',
      runs: [
        { w: object({ a: 2, b: "s" }), v: 1 },
        { w: 2, v: "s" },
      ],
      checks: ["1 {}", "3 {a: string, b: string}", "6 string"],
      ends: ["said", "failed TSR058 line 3"],
    },
    {
      name: "copies of an outside value under tests of different paths",
      source:
        'let seed = w\nif seed.b is string {\nlet p = seed\nif seed.a is string { p = seed }\nlet n = "x"\nn = p.a\nsay n\n}\nexit\n',
      runs: [
        { w: object({ a: 2, b: "s" }), v: 1 },
        { w: 2, v: "s" },
      ],
      // (line 4 settles `p.a`, so line 3's earlier store owes its check, #3986)
      checks: ["3 string", "6 string"],
      ends: ["failed TSR058 line 3", "failed TSR017 line 2"],
    },
    {
      // (a loop variable over a tested list is an element of the tested type, #3946's resolution)
      name: "a loop variable over a tested list",
      source: "let a = w\nif a is list[string] { for k in a { k = v\nsay k } }\nexit\n",
      runs: [
        { w: list("seed"), v: 2 },
        { w: list("seed"), v: "fit" },
      ],
      checks: ["2 string"],
      ends: ["failed TSR058 line 2", "said fit"],
    },
  ];
  assert.deepEqual(failures(rows), []);
});

test("a test of an identity call's result checks no path: it narrows, proves and marks nothing of the argument, and each call keeps its own type (#3856)", () => {
  // (V30 §13: a call is no path; r4-452's view still reads each call's value as its own argument's, V30 §11)
  const id = "function id(x) { return x }\n";
  const optional = `${id}let n: integer? = 1\nif w == 1 { n = null }\n`;
  const planned: Row[] = [
    {
      name: "a type test of the call",
      source: `${id}let s = w\nif id(s) is integer { let c=s\nc=v\nsay c }\nexit\n`,
      runs: [{ w: 2, v: "bad" }],
      checks: [],
      ends: ["said bad"],
    },
    {
      name: "a switch on the call's argument in parentheses",
      source: `${id}let s = w\nswitch id((s)) {\ncase is integer { let c=s\nc=v\nsay c }\n}\nexit\n`,
      runs: [{ w: 2, v: "bad" }],
      checks: [],
      ends: ["said bad"],
    },
    {
      name: "a host value's member compared through the call",
      source: `${id}if id({a: w}).a > 1 { say 2 }\nexit\n`,
      globals: ["w"],
      runs: [{ w: 2 }, { w: 0 }],
      ends: ["said 2", "said"],
    },
    {
      // (the last: no test is entered within an outer logical, so the argument's check stays)
      name: "a null test guarding a read inside the call's argument, and one inside a tested logical within an outer and",
      source: `${optional}function takeIt(x: integer): boolean { return x == 1 }\nif id(n != null and n > 0) { say 1 }\nif n != null and id(n > 0) { say n + 1 }\nif w == 2 and (n != null and takeIt(id(n))) is boolean { say 3 }\nexit\n`,
      globals: ["w"],
      runs: [{ w: 1 }, { w: 2 }],
      checks: ["7 integer"],
      ends: ["said", "said 1, 2, 3"],
    },
  ];
  const refused: [name: string, source: string, errors: readonly string[]][] = [
    [
      "a null comparison of the call",
      `${optional}if id(n) != null { say n + 1 }\nexit\n`,
      ["TSV043 line 4"],
    ],
    [
      "an ordered comparison of the call",
      `${id}let i: number = 2\nif id(i) < 3 { repeat i { say 1 } }\nexit\n`,
      ["TSV011 line 3"],
    ],
    [
      "an ordered comparison of an element read at the call",
      `${id}let xs: list[number] = [2]\nlet i = 0\nif xs[id(i)] < 3 { repeat xs[i] { say 1 } }\nexit\n`,
      ["TSV011 line 4"],
    ],
    [
      "a null test inside the call's argument, after the call",
      `${optional}if id(n != null and n > 0) and n > 1 { say 1 }\nexit\n`,
      ["TSV043 line 4"],
    ],
    [
      "an element of another kind through another call",
      `${id}if id([1])[0] { say 1 }\nif id([true])[0] { say 2 }\nexit\n`,
      ["TSV043 line 2"],
    ],
    [
      // (a logical inside a walked tree's span is not walked again, so `i < 3` guards nothing there: #6751, #6762)
      "an ordered test inside the call in an ask's prefill within an outer and",
      `${id}let i = 2\nif askChoice("Proceed?", prefill: id(i < 3 and i)) and true { say 2 }\nexit\n`,
      ["TSV043 line 3"],
    ],
  ];
  const errors = refused.flatMap(([name, source, expected]) =>
    HELD_MODES.flatMap((mode) => {
      const { diagnostics } = mode.run(() =>
        publishedRoute([{ path: "main.tease", source }], ["w"]),
      );
      const found = diagnostics
        .filter((diagnostic) => diagnostic.severity === "error")
        .map((diagnostic) => `${diagnostic.code} line ${diagnostic.span.start.line + 1}`);
      return JSON.stringify(found) === JSON.stringify(expected)
        ? []
        : [`${name} [${mode.name}]: ${JSON.stringify(found)}`];
    }),
  );
  assert.deepEqual([...errors, ...failures(planned)], []);
});

test("a literal that holds a whole outside value under a test of its member gives the member's read the tested type (#3844)", () => {
  const runs = [
    { w: object({ q: "seed", spare: 1 }), v: 2 },
    { w: object({ q: "seed", spare: 1 }), v: "fit" },
  ];
  const tested = (body: string) => `let a=w\nif a.q is string {\n${body}\nsay c\n}\nexit\n`;
  const rows: Row[] = [
    {
      name: "a record",
      source: tested("let b={o:a}\nlet c=b.o.q\nc=v"),
      runs,
      checks: ["5 string"],
      ends: ["failed TSR058 line 5", "said fit"],
    },
    {
      name: "a list",
      source: tested("let b=[a]\nlet c=b[0].q\nc=v"),
      runs,
      checks: ["5 string"],
      ends: ["failed TSR058 line 5", "said fit"],
    },
    {
      name: "a record of a list",
      source: tested("let b={o:[a]}\nlet c=b.o[0].q\nc=v"),
      runs,
      checks: ["5 string"],
      ends: ["failed TSR058 line 5", "said fit"],
    },
    {
      // (a tested path two steps deep: the floor below its first step, the store at the root)
      name: "a copy, its tested path two steps deep",
      source: "let a=w\nif a.q.r is string {\nlet b={o:a}\nlet c=b.o.q.r\nc=v\nsay c\n}\nexit\n",
      runs: [
        { w: object({ q: object({ r: "seed" }) }), v: 2 },
        { w: object({ q: object({ r: "seed" }) }), v: "fit" },
      ],
      checks: ["5 string"],
      ends: ["failed TSR058 line 5", "said fit"],
    },
    {
      name: "a store into the member through the literal",
      source: tested("let b={o:a}\nb.o.q=v\nlet c=b.o.q"),
      runs,
      checks: ["4 requireExisting", "4 string"],
      ends: ["failed TSR058 line 4", "said fit"],
    },
  ];
  assert.deepEqual(failures(rows), []);
});

test("a copy of a tested read of a place that inherits a written type takes the tested kind, so a later outside store into it is checked (#4136)", () => {
  // (the read's place inherits the written result type; its own test narrows that place at the read, V30 §§12–13)
  const tested = (result: string, body: string, test = "p is integer") =>
    `function calculate: ${result}\nlet p = calculate()\nif ${test} {\n${body}\n}\nexit\n`;
  const STORE = "let n = p\nn = v\nsay n";
  const runs = [{ v: 2.5 }, { v: 3 }];
  const written = (body: string) =>
    `let s: number = w\nif s is integer {\nlet p = s\n${body}\n}\nexit\n`;
  const rows: Row[] = [
    {
      name: "a number result",
      source: tested("number { return 9.0 }", STORE),
      runs,
      checks: ["5 integer"],
      ends: ["failed TSR058 line 5", "said 3"],
    },
    {
      name: "a record literal's named cell",
      source: tested("number { return 9.0 }", "let n = {points: p}\nn.points = v\nsay n.points"),
      runs,
      checks: ["5 integer"],
      ends: ["failed TSR058 line 5", "said 3"],
    },
    {
      // (the test decides before the union's member that admits its kind)
      name: "a tested element of a dict result with a union element type",
      source: tested(
        "dict[string, number | string] { return dict{a: 9.0} }",
        'let n = p["a"]\nn = v\nsay n',
        'p["a"] is integer',
      ),
      runs,
      checks: ["5 integer"],
      ends: ["failed TSR058 line 5", "said 3"],
    },
    {
      // (one kind only: a test that leaves two decides no one kind, so the copy keeps both valid kinds)
      name: "a dict result tested to hold two kinds",
      source: tested(
        'dict[string, number | string] { return dict{a: 9.0, b: "seed"} }',
        'let n = p\nn["a"] = v\nsay n["a"]\nsay n["b"]',
        "p is dict[string, integer | string]",
      ),
      runs: [{ v: 3 }],
      ends: ["said 3, seed"],
    },
    {
      name: "an element of a tested list result",
      source: tested(
        "list[number] { return [9.0] }",
        "let n = p\nn = [v]\nsay n",
        "p is list[integer]",
      ),
      runs,
      checks: ["5 list<integer>"],
      ends: ["failed TSR058 line 5", "said [3]"],
    },
    {
      // (the copy widens by its own store, V30 §12)
      name: "a later fraction stored into the copy",
      source: tested("number { return 9.0 }", "let n = p\nn = 2.5\nsay n"),
      runs: [{ v: 1 }],
      checks: [],
      ends: ["said 2.5"],
    },
    {
      // (only the copied read's own test decides: `p` copies `s`'s written type, and `s`'s test does not cross it, #3980)
      name: "a copy of an untested copy of a tested written place",
      source: written("let n = p\nn = v\nsay n"),
      runs: runs.map((run) => ({ ...run, w: 9 })),
      checks: ["1 number", "5 number"],
      ends: ["said 2.5", "said 3"],
    },
    {
      name: "a copy of that copy tested itself",
      source: written("if p is integer {\nlet n = p\nn = v\nsay n\n}"),
      runs: runs.map((run) => ({ ...run, w: 9 })),
      checks: ["1 number", "6 integer"],
      ends: ["failed TSR058 line 6", "said 3"],
    },
    {
      // (a copy of a written place keeps its written type under a test, #3980's ruling)
      name: "a copy of a written place holding the result",
      source: tested("number { return 9.0 }", STORE).replace("let p =", "let p: number ="),
      runs,
      checks: ["5 number"],
      ends: ["said 2.5", "said 3"],
    },
    {
      name: "a copy of a written union dict tested whole",
      source:
        'let p: dict[string, number | string] = dict{a: 9.0}\nif p is dict[string, integer] {\nlet n = p\nn["a"] = v\nsay n["a"]\n}\nexit\n',
      runs,
      checks: ["4 number|string"],
      ends: ["said 2.5", "said 3"],
    },
  ];
  assert.deepEqual(failures(rows), []);
});

test("a test that proves nothing gives a copy no type: an untested way in", () => {
  const rows: Row[] = [
    {
      name: "an or whose way in is untested",
      source: "let s = w\nif s is not string or s != null {\nlet x = s\nx = v\nsay x\n}\nexit\n",
      runs: [
        { w: "seed", v: 2 },
        { w: 3, v: "fit" },
      ],
      checks: [],
      ends: ["said 2", "said fit"],
    },
  ];
  assert.deepEqual(failures(rows), []);
});

test("a written type bounds a proof: its own check stays, and a test it makes always false proves nothing", () => {
  const rows: Row[] = [
    {
      // (the written destination keeps its check at the outside store, the proof beside it)
      name: "a written copy of a tested value",
      source: "let s = w\nif s is string {\nlet x: string = s\nx = v\nsay x\n}\nexit\n",
      runs: OUTSIDE,
      checks: ["4 string"],
      ends: ["failed TSR058 line 4", "said fit"],
    },
    {
      // (a proved kind is no kind of the written place: the guard of its read stays, AD-3)
      name: "a tested value through a written parameter into a written place",
      source:
        "function relay(x: number): number { return x }\nlet n = w\nif n is integer { let whole: integer = relay(n) }\nexit\n",
      runs: [{ w: 2, v: 2 }],
      checks: ["3 integer"],
      ends: ["said"],
    },
    {
      // (round 1, F1: no run passes the ingress check with an object, so the arm's read is no compile error)
      name: "a test a written list type makes always false",
      source: 'let s: list[string] = w\nif s is object {\n  say s[0]\n}\nsay "done"\nexit\n',
      runs: [{ w: list("seed"), v: 2 }],
      checks: ["1 list<string>"],
      ends: ["said done"],
    },
  ];
  assert.deepEqual(failures(rows), []);
});

const SEED =
  "let seed = {f0: w, f1: w}\nlet c0 = seed\nlet c1 = seed\nif seed.f1 is string { c1 = seed }\n";

test("a copy proved apart from a plain copy of one source keeps its proof in a literal, in either order and every mode, and a write to the tested path or another test parts two copies", () => {
  const selectedRuns = [{ w: 3, v: "fit" }, ...OUTSIDE];
  const selectedChecks = ["1 {}", "3 {f1: string}", "7 string"];
  const selectedEnds = ["failed TSR058 line 3", "failed TSR058 line 7", "said fit"];
  const rows: Row[] = [
    {
      // #3986: line 4 settles c1.f1, so its earlier copy and the selected cell's later write each owe a check.
      name: "the proved cell second",
      source: `${SEED}let xs = [c0, c1]\nlet z = xs[1]\nz.f1 = v\nsay z.f1\nexit\n`,
      runs: selectedRuns,
      checks: selectedChecks,
      ends: selectedEnds,
    },
    {
      name: "the proved cell first",
      source: `${SEED}let xs = [c1, c0]\nlet z = xs[0]\nz.f1 = v\nsay z.f1\nexit\n`,
      runs: selectedRuns,
      checks: selectedChecks,
      ends: selectedEnds,
    },
    // (the later copy's proof is the inner tests', which compose to `integer`, the earlier's the outer `number`'s:
    // the two answer apart, so the integer store runs)
    ...["[b, a]\nlet z = xs[1]", "[a, b]\nlet z = xs[0]"].map((cells, index): Row => ({
      name: `copies under different tests, the inner one ${index === 0 ? "second" : "first"}`,
      source: `let s = {f: w}\nif s.f is number {\nlet b = s\nif s.f is integer {\nif s.f is number {\nlet a = s\nlet xs = ${cells}\nlet out: integer = z.f\nsay out\n}\n}\n}\nexit\n`,
      globals: ["w"],
      runs: [{ w: 4 }],
      checks: ["1 {}", "9 integer"],
      ends: ["said 4"],
    })),
    // (the write ends the test's fact for the later copy, which a written place then checks)
    ...["[a, b]\nlet z = xs[1]", "[b, a]\nlet z = xs[0]"].map((cells, index): Row => ({
      name: `copies on either side of a write, the later one ${index === 0 ? "second" : "first"}`,
      source: `let s = {f: w}\nif s.f is string {\nlet a = s\ns.f = v\nlet b = s\nlet xs = ${cells}\nlet out: string = z.f\nsay out\n}\nexit\n`,
      runs: [
        { w: "seed", v: 12 },
        { w: "seed", v: "changed" },
      ],
      checks: ["1 {}", "8 string"],
      ends: ["failed TSR058 line 8", "said changed"],
    })),
  ];
  assert.deepEqual(failures(rows), []);
});

test("a place that also holds an untested copy is checked before a read takes the type a proved copy decides", () => {
  // (which store's check stops the copy rows, the receiving decision's test pins, #3986)
  const WRONG = [
    { w: 3, v: "fit" },
    { w: "seed", v: 2 },
  ];
  const rows: Row[] = [
    {
      name: "a written read of the place",
      source: `${SEED}let n: string = c1.f1\nsay n\nexit\n`,
      runs: WRONG,
      checks: ["1 {}", "3 {f1: string}", "5 string"],
      ends: ["failed TSR058 line 3", "said seed"],
    },
    {
      name: "a written read of a literal cell of the place",
      source: `${SEED}let xs = [c0, c1]\nlet z = xs[1]\nlet n: string = z.f1\nsay n\nexit\n`,
      runs: WRONG,
      ends: ["failed TSR058 before line 8", "said seed"],
    },
    {
      name: "a written read of a copy of the place",
      source: `${SEED}let z = c1\nlet n: string = z.f1\nsay n\nexit\n`,
      runs: WRONG,
      ends: ["failed TSR058 before line 7", "said seed"],
    },
    {
      // (the proved copy's entry before the untested one's)
      name: "a written read, the proved store first",
      source:
        'let seed = {f0: w, f1: w}\nlet c1 = {f0: 1, f1: "x"}\nif seed.f1 is string { c1 = seed }\nif u { c1 = seed }\nlet n: string = c1.f1\nsay n\nexit\n',
      globals: ["w", "v", "u"],
      runs: [
        { w: 3, v: "fit", u: true },
        { w: "s", v: 2, u: true },
      ],
      checks: ["1 {}", "3 {f0: integer, f1: string}", "4 {f0: integer, f1: string}", "5 string"],
      ends: ["failed TSR058 line 4", "failed TSR058 line 3"],
    },
    {
      // (asked at the place itself, the decision reaches the untested copy store, which V30 §12 checks)
      name: "an outside store into the place",
      source: `${SEED}c1.f1 = v\nsay c1.f1\nexit\n`,
      runs: WRONG,
      checks: ["1 {}", "3 {f1: string}", "5 string"],
      ends: ["failed TSR058 line 3", "failed TSR058 line 5"],
    },
    {
      // (control: a literal decides; the decision reaches the untested copy store through the receiving copy)
      name: "a literal-decided place, stored through a copy",
      source:
        'let seed = {f: w}\nlet c1 = seed\nif u { c1 = {f: "a"} }\nlet z = c1\nz.f = v\nsay z.f\nexit\n',
      globals: ["w", "v", "u"],
      runs: [
        { w: 3, v: "fit", u: false },
        { w: "s", v: 2, u: false },
      ],
      checks: ["1 {}", "2 {f: string}", "5 string"],
      ends: ["failed TSR058 line 2", "failed TSR058 line 5"],
    },
  ];
  assert.deepEqual(failures(rows), []);
});

/** What a plan says from a reading pause to its end, after a save taken there is restored as the runtime wrote it. */
function restoredSays(plan: InstructionPlan, hostValue: SerializableRuntimeValue): string[] {
  const build = emittedBuild(plan);
  const paused = createFreshGeneratedSession(build, { globals: { hostValue } });
  paused.run();
  assert.equal(paused.view().status, "waiting");
  const save = paused.exportSave();
  const session = restoreGeneratedSession(build, save);
  assert.equal(session.exportSave(), save);
  const says: string[] = [];
  while (session.view().status === "waiting") {
    const gate = session.view().foregroundAction;
    assert.equal(gate?.kind, "chatPacingGate");
    for (const event of [...session.observeTime(gate.deadlineMs).events, ...session.run().events])
      if (event.kind === "say") says.push(event.text);
  }
  assert.equal(session.view().status, "halted");
  return says;
}

test("a store's check a test makes redundant is owed by no way in: a computed, host or stored value, or a restored save, reaches it with the tested kind (#3844)", () => {
  // (the base's checks at `let xs = …` and `n = p.b`, dropped: the test before each proves the stored value. An edited
  // save is held by the restore, #3514)
  const rows = [
    {
      store: "let xs = a otherwise",
      source: (value: string) =>
        `let a = ${value}\nif a is list[string] {\nsay "p"\nlet xs = a otherwise ["x"]\nsay xs.join()\n}\nexit\n`,
      computed: '["t"]',
      fallback: '["d"]',
      good: list("t"),
      wrong: [list(2), "s", list(list("t"))],
      says: ["p", "t"],
    },
    {
      store: "n = p.b",
      // (each value's `a` is text: line 4 settles `p.a`, so line 3's store owes its check, #3986)
      source: (value: string) =>
        `let seed = ${value}\nif seed.b is string {\nlet p = seed\nif seed.a is string { p = seed }\nlet n = "x"\nsay "p"\nn = p.b\nsay n\n}\nexit\n`,
      computed: '{a: "t", b: "s"}',
      fallback: '{a: "u", b: "d"}',
      good: object({ a: "t", b: "s" }),
      wrong: [object({ a: "t", b: 2 })],
      says: ["p", "s"],
    },
  ];
  for (const row of rows)
    for (const mode of HELD_MODES) {
      const plans = [row.computed, "hostValue", `load "k", default: ${row.fallback}`].map(
        (value) => {
          const source = row.source(value);
          const plan = mode.run(() => candidate(source)).plan;
          assert.ok(plan !== null, `${row.store} [${mode.name}] ${value}`);
          // (no check starts on the store's line)
          const line = (offset: number) => source.slice(0, offset).split("\n").length;
          const at = line(source.indexOf(row.store));
          const unchecked = checksOf(plan).every(
            (check) => line(Number(check.split(":")[0])) !== at,
          );
          assert.ok(
            unchecked,
            `${row.store} [${mode.name}] ${value}: ${checksOf(plan).join(", ")}`,
          );
          return plan;
        },
      );
      const [computed, host, stored] = [plans[0]!, plans[1]!, plans[2]!];
      const says = (
        plan: InstructionPlan,
        hostValue: SerializableRuntimeValue,
        storage?: SerializableRuntimeValue,
      ) =>
        runGlobals(
          plan,
          { hostValue },
          storage === undefined ? undefined : [{ key: "k", value: storage }],
        ).said.map((said) => said.text);
      const name = `${row.store} [${mode.name}]`;
      assert.deepEqual(says(computed, null), row.says, name);
      assert.deepEqual(
        [row.good, ...row.wrong].map((value) => says(host, value)),
        [row.says, ...row.wrong.map(() => [])],
        name,
      );
      // (a stored value of another kind is ignored by `load`, which gives its default)
      assert.deepEqual(
        [row.good, ...row.wrong].map((value) => says(stored, null, value)),
        [row.says, ...row.wrong.map(() => ["p", "d"])],
        name,
      );
      assert.deepEqual(restoredSays(host, row.good), row.says.slice(1), name);
    }
});

test("a call's result a test proves keeps today's check at its store in the plan, in every mode (#3844)", () => {
  // (records whose core answer lost its check, one per route to the store: a returned record's field, an operation,
  // a parameter's field; `FunctionPlaces.keptChecks` keeps today's check in the plan)
  const names = [
    "cp9-cells/r46/guard/result-literal-projection/guarded",
    "cp9-cells/r46/m3/astra-m3/guard-call/arithmetic",
    "cp9-cells/r46/m3/sol-m3/guard-call-27",
  ];
  const fixture = new Map(readFixture().map((record) => [record.name, record]));
  for (const name of names) {
    const source = fixture.get(name)!.files[0]!.source;
    const today = compileSource(source, OPTIONS).plan;
    assert.ok(today !== null, name);
    assert.equal(checksOf(today).length, 1, name);
    for (const mode of HELD_MODES) {
      const plan = mode.run(() => candidate(source)).plan;
      assert.ok(plan !== null, `${name} [${mode.name}]`);
      assert.deepEqual(checksOf(plan), checksOf(today), `${name} [${mode.name}]`);
    }
  }
});

test("a copy read out of a cycle of copies under a test of its part needs no check where every part is proved or written, and a store whose proved part cannot fit is an error (#3844)", () => {
  // (the family generators' ring witness: `g` is only ever `typed`, a written value; `f` is proved by the test)
  const ring = (written: string) =>
    `let typed:${written}\nlet root={f:typed,g:typed}\nlet foreign={f:hostValue,g:typed}\nlet a=foreign\nlet b=a\nlet mid=b\na=mid\nlet c=root\nif mid.f is integer {c=mid}\n`;
  const rows: Row[] = [
    {
      name: "a ring of copies of a part-tested value",
      source: `${ring("integer=1")}exit\n`,
      globals: ["hostValue"],
      runs: [{ hostValue: 2 }, { hostValue: "text" }, { hostValue: 2.5 }, { hostValue: null }],
      checks: [],
      ends: ["said", "said", "said", "said"],
    },
  ];
  assert.deepEqual(failures(rows), []);
  // (V30 §12: `c` holds lists at `f`, and the store gives it the proved integer, so every run that reaches it fails)
  assertIncompatible(`${ring("list[integer]=[1]")}exit\n`, 9);
});

test("a whole copy whose tested member cannot fit the place a literal decided is an error at the copy (V30 §12, #3844)", () => {
  // (`out` is `{q: integer}` from its literal; the copy gives it the proved `string` at `q`)
  assertIncompatible(
    "let src = {q: hostValue}\nlet out = {q: 1}\nif src.q is string { out = src }\nsay out.q\nexit\n",
    3,
  );
});

test("a read of an unwritten place after a store of outside data checked against its decided kind has that kind (#5272)", () => {
  // (V30 §12, ADR 0021 rules 1.1 and 1.7: the store's check keeps every other kind out, so a test of one is false)
  const inherited = (kind: string, seed: string, store: string, body: string) =>
    `function calc: ${kind} { return ${seed} }\nlet p = calc()\n${store}\nif p is integer {\n${body}\n}\nsay "after"\nexit\n`;
  const STORES = {
    "straight-line": "p = replacement",
    "under a condition": "if flag {\np = replacement\n}",
    "on both arms": "if flag {\np = replacement\n} else {\np = replacement\n}",
  };
  const fail = (store: string) => `failed TSR058 line ${3 + (store.startsWith("if") ? 1 : 0)}`;
  const runs = [
    { replacement: "next", v: "next", flag: true },
    { replacement: 8, v: "next", flag: true },
  ];
  const globals = ["replacement", "v", "flag"];
  const rows: Row[] = [
    ...Object.entries(STORES).map(([how, store]) => ({
      name: `a record literal's named cell, the store ${how}`,
      source: inherited("string", '"seed"', store, "let n = {copy: p}\nn.copy = v\nsay n.copy"),
      globals,
      runs,
      ends: ["said after", fail(store)],
    })),
    {
      name: "a written variable",
      source: inherited("string", '"seed"', STORES["straight-line"], "let m: string = p\nsay m"),
      globals,
      runs,
      ends: ["said after", "failed TSR058 line 3"],
    },
    {
      name: "a variable a literal decided, the place decided by a literal",
      source:
        'let p = "seed"\np = replacement\nlet m = "other"\nif p is integer {\nm = p\nsay m\n}\nsay "after"\nexit\n',
      globals,
      runs,
      ends: ["said after", "failed TSR058 line 2"],
    },
    {
      name: "control: a plain copy",
      source: inherited("string", '"seed"', STORES["straight-line"], "let n = p\nn = v\nsay n"),
      globals,
      runs,
      ends: ["said after", "failed TSR058 line 3"],
    },
    {
      name: "control: the place written",
      source: inherited(
        "string",
        '"seed"',
        STORES["straight-line"],
        "let m: string = p\nsay m",
      ).replace("let p =", "let p: string ="),
      globals,
      runs,
      ends: ["said after", "failed TSR058 line 3"],
    },
    {
      name: "control: no store of outside data",
      source: inherited("string", '"seed"', "", "let n = {copy: p}\nn.copy = v\nsay n.copy"),
      globals,
      runs: runs.slice(0, 1),
      ends: ["said after"],
    },
  ];
  assert.deepEqual(failures(rows), []);
});
