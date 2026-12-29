import assert from "node:assert/strict";
import test from "node:test";

import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { MODES, checkedByLine } from "../../helpers/type-core-oracles.js";
import { judged } from "../../helpers/type-core-switch-conjunction.js";
import { routeRow, routeRows } from "../../helpers/type-core-switch-routes.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";

/** A read's compile errors and run-time checks by the core's analysis alone, by code. */
function readAt(source: string, read: string): { errors: string[]; checks: string[] } {
  const line = `main.tease:${source.split("\n").indexOf(read) + 1} `;
  const { errors, checks } = checkedByLine([{ path: "main.tease", source }], MODES[0]!)!;
  const of = (entries: readonly string[]): string[] =>
    entries.filter((entry) => entry.startsWith(line)).map((entry) => entry.slice(line.length));
  return { errors: of(errors), checks: of(checks) };
}

/** A source's plan on the candidate route, or `null`. */
const planOf = (source: string): ReturnType<typeof compileProjectWithBackend>["plan"] =>
  compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: ["hostValue"] },
    CORE_BACKEND,
  ).plan;

/** Whether a source compiles to a plan on the candidate route. */
const planned = (source: string): boolean => planOf(source) !== null;

/** Where a run of a source's candidate plan stops, as `CODE@line`, or `null` where it ends with no fault. */
function stop(source: string, hostValue: boolean | number): string | null {
  const plan = planOf(source)!;
  const { events } = firstStop(plan, { globals: { hostValue } });
  const fault = events.find((event) => event.kind === "runtimeFailure");
  return fault === undefined ? null : `${fault.code}@${fault.span.start.line + 1}`;
}

/** A `switch`'s `if` chain: `if (t1) {A1} else if not (t1) and (t2) {A2} … else { exit }`. */
function chainOf(tests: readonly string[], arms: readonly string[], last: string): string {
  const conditions = [
    ...tests.map((test, k) =>
      [...tests.slice(0, k).map((t) => `not (${t})`), `(${test})`].join(" and "),
    ),
    tests.map((t) => `not (${t})`).join(" and "),
  ];
  return `${conditions.map((condition, k) => `${k === 0 ? "if" : " else if"} ${condition} ${k < tests.length ? arms[k] : last}`).join("")} else { exit }`;
}

/** A case head's test of `o`, as an `if` spells it: a list as an `or` of its values. */
const testOf = (head: string): string => {
  const values = head
    .split(", ")
    .map((value) => (value.startsWith("is ") ? `o ${value}` : `o == ${value}`));
  return values.length === 1 ? values[0]! : values.map((value) => `(${value})`).join(" or ");
};

/**
 * #3524's second recorded difference, recorded with #3556: past a `switch` whose leading case ends, where two arms
 * reach the join, its `if` chain proves the read and the `switch` keeps the warning and its check.
 */
const recorded = (name: string): boolean =>
  /^(variable|property): case null E, case 1, default; .*; read after$/.test(name);

/*
 * Six sampled rows. Each `switch` answers as its `if` chain does by `judged`'s comparison; the kind counts below
 * (five `equal`, one with no plan on either side) require it of all six. The full product is the evidence's, through
 * the same helpers.
 */
const SUITE_ROWS: readonly string[] = [
  "unrelated: case is not object; in a function, return; read after",
  "variable: case 1, case null E; in a loop, break; read in an arm",
  "load: case 1 P, default P; in a loop, continue; read after",
  "load: case is integer, default E; in a switch arm, exit; read after",
  "load: case null X, default; in an if arm, exit; read after",
  "property: case 1 P, default P; top, exit; read after",
];

test("the route rule reads a `switch`'s arms as its `if` chain's, under six sampled holders, checked by runs (#2674)", () => {
  const rows = routeRows().filter((row) => SUITE_ROWS.includes(row.name));
  assert.equal(rows.length, SUITE_ROWS.length);
  assert.ok(!rows.some((row) => recorded(row.name)));
  const kinds = new Map<string, number>();
  const failures: string[] = [];
  for (const row of rows) {
    const { kind, failures: failed } = judged(row);
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    for (const failure of failed) failures.push(`${row.name}: ${failure}`);
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(Object.fromEntries([...kinds].sort(([a], [b]) => (a < b ? -1 : 1))), {
    equal: 5,
    "equal, no plan on either side": 1,
  });
});

test("past a `switch` whose leading case ends and two of whose arms reach the read, the `switch` plans with no error at the read its `if` chain proves, the class recorded with #3556; a read a run reaches with `null` keeps its warning and stops the run there (#2674)", () => {
  const rows = routeRows()
    .filter((spec) => recorded(spec.name))
    .map(routeRow);
  assert.equal(rows.length, 12);
  for (const row of rows) {
    // (no run reaches the read with `null`; whether the check stays is #3556's, so no error and a plan are asserted, not the checks)
    assert.deepEqual(readAt(row.source, row.read).errors, [], row.name);
    assert.ok(planned(row.source), row.name);
    assert.deepEqual(readAt(row.conjunction, row.read), { errors: [], checks: [] }, row.name);
  }
  const needed = routeRows().find(
    (spec) => spec.name === "unrelated: case is not object; top, exit; read after",
  )!;
  const row = routeRow(needed);
  assert.deepEqual(readAt(row.source, row.read), { errors: [], checks: ["TSV011"] }, needed.name);
  // (`hostValue` a boolean writes `null`: the `repeat` checks its count itself and stops the run at the read)
  const line = row.source.split("\n").indexOf(row.read) + 1;
  assert.equal(stop(row.source, true), `TSR043@${line}`, needed.name);
  assert.equal(stop(row.source, 2), null, needed.name);
});

test("in the sampled forms, a `switch` turns the route default on only as its `if` chain does, so an unrelated read keeps its error where the chain's does (#3625)", () => {
  // (cases that leave `o` no kind together, none alone; a list the chain's conjunction negates, and one it tests first)
  const read = "repeat n {}";
  const nullable = (value: string): string => `let o = ${value}\nif hostValue == 2 { o = null }`;
  const error = { errors: ["TSV011"], checks: [] };
  const sequences: readonly [string, readonly string[], { errors: string[]; checks: string[] }][] =
    [
      [nullable("1"), ["is integer", "null"], error],
      [nullable("1"), ["null", "is integer"], error],
      [nullable("1"), ["is number", "null"], error],
      [nullable("true"), ["is boolean", "null"], error],
      ["let o: integer? = null", ["1", "null, 2"], error],
      ["let o: integer? = null", ["null, 2", "1"], { errors: [], checks: ["TSV011"] }],
    ];
  for (const [declared, heads, expected] of sequences)
    for (const explicit of [false, true])
      for (const before of [false, true]) {
        const last = explicit ? '{ say "x" }' : "{}";
        const statement = `switch o {\n${heads.map((head) => `case ${head} { say "x" }`).join("\n")}${explicit ? `\ndefault ${last}` : ""}\n}`;
        const twin = chainOf(
          heads.map(testOf),
          heads.map(() => '{ say "x" }'),
          last,
        );
        const program = (pair: string): string =>
          `let n = 1\nif hostValue is boolean { n = null }\n${declared}\n${before ? `repeat 1 {}\n${read}\n${pair}` : `${pair}\nrepeat 1 {}\n${read}`}\nexit\n`;
        const name = `${heads.join(", ")}${explicit ? ", default" : ""}; read ${before ? "before" : "after"}`;
        assert.deepEqual(readAt(program(twin), read), expected, name);
        assert.deepEqual(readAt(program(statement), read), expected, name);
      }
});

test("a list case that leaves its `switch`'s later arms no value carries to the farthest arm, so a loop in it does not keep a following loop's read from its error (#3625)", () => {
  const read = "let whole: integer = n";
  for (const hazard of [1, 2]) {
    const arms = [0, 1, 2].map((k) =>
      k === hazard ? '{ repeat 1 { say "hazard" } }' : '{ say "pass" }',
    );
    const statement = `switch o {\ncase null, 2 ${arms[0]}\ncase 1 ${arms[1]}\ndefault ${arms[2]}\n}`;
    const twin = chainOf([testOf("null, 2"), testOf("1")], arms, arms[2]!);
    const program = (pair: string): string =>
      `let n: integer? = 1\nlet g = {k: 1}\nif g is not object { say "gate" }\nlet o: integer? = null\n${pair}\nrepeat 2 {\n${read}\nn = null\n}\nexit\n`;
    const name = hazard === 1 ? "the loop in `case 1`" : "the loop in `default`";
    assert.deepEqual(readAt(program(twin), read), { errors: ["TSV041"], checks: [] }, name);
    assert.deepEqual(readAt(program(statement), read), { errors: ["TSV041"], checks: [] }, name);
  }
});

const work = (source: string): number =>
  analyseCore(coreRequest([{ path: "main.tease", source }])!).budget.total;

test("an arm a literal subject prunes passes no test and ends no `if` arm, as the chain's live arm does not (#3654)", () => {
  // (the chain's `if (1 == 1)` is not folded, so its other arm stays live; a pruned arm counts as open, read neither in
  // the route rule's tests nor in its endings)
  const read = 'repeat load("q", default: null) {}';
  const proof = 'if load("q", default: null) != null {} else { exit }';
  const program = (pair: string): string =>
    `let typed: integer? = load("q", default: 1)\nif hostValue is integer { save 2 as "q" }\n${pair}\nrepeat 1 {}\n${read}\nexit\n`;
  const shapes: readonly [string, string, string][] = [
    [
      "a proof in the selected arm, beside a pruned arm that passes",
      `switch 1 {\ncase 1 { ${proof} }\ndefault { say "o" }\n}`,
      `if (1 == 1) { ${proof} } else if not (1 == 1) { say "o" } else { exit }`,
    ],
    [
      "an exiting selected arm in an outer `if` arm, beside a pruned arm that passes",
      `if hostValue == 99 { switch 1 {\ncase 1 { exit }\ndefault { say "o" }\n} } else { ${proof} }`,
      `if hostValue == 99 { if (1 == 1) { exit } else if not (1 == 1) { say "o" } else { exit } } else { ${proof} }`,
    ],
  ];
  for (const [name, statement, chain] of shapes)
    assert.deepEqual(readAt(program(statement), read), readAt(program(chain), read), name);
});

test("a proved `switch` arm lowers its statement's open arms once, so from 200 to 2,000 cases the route rule's work per case grows no faster than the logarithm of the cases (#2674)", () => {
  // (every arm proves the load before the use after the `switch`, so a scan of every sibling per proof grows with the
  // square; the statement tree's sort and admission's `landingIndex` add the logarithm, read `switch` or not;
  // six-digit case values keep each case's text alike)
  const proved = 'if load("k", default: null) != null {} else { exit }';
  const shape = (width: number): string =>
    `let written: integer? = load("k", default: 1)\nswitch hostValue {\n${Array.from({ length: width }, (_, i) => `case ${100_000 + i} { ${proved} }`).join("\n")}\ndefault { ${proved} }\n}\nrepeat load("k", default: null) {}\nexit\n`;
  const share = (width: number): number => (work(shape(2 * width)) - work(shape(width))) / width;
  const [small, large] = [share(100), share(1_000)];
  assert.ok(
    large <= (small * Math.ceil(Math.log2(2_000))) / Math.ceil(Math.log2(200)),
    `${small} to ${large}`,
  );
});

test("a `switch`'s subject is peeled once for its `if` chain's tests, so a value case's work does not grow with the subject's parentheses (#3625)", () => {
  // (the route default reads every arm: one case listing `null` and every value, or `case null` followed by one arm
  // per value. A subject peeled per value charges each value its 200 parentheses, several times the bare share;
  // peeled once, the share stays)
  const shape = (depth: number, width: number, list: boolean): string => {
    const values = Array.from({ length: width }, (_, i) => `${100_000 + i}`);
    const cases = list
      ? `case null, ${values.join(", ")} {}`
      : `case null {}\n${values.map((value) => `case ${value} {}`).join("\n")}`;
    return `let n = 1\nif hostValue is boolean { n = null }\nlet o = 1\nif hostValue == 2 { o = null }\nswitch ${"(".repeat(depth)}o${")".repeat(depth)} {\n${cases}\n}\nrepeat 1 {}\nrepeat n {}\nexit\n`;
  };
  for (const list of [true, false]) {
    const share = (depth: number): number =>
      (work(shape(depth, 400, list)) - work(shape(depth, 200, list))) / 200;
    const [bare, deep] = [share(0), share(200)];
    assert.ok(deep <= 2 * bare, `${list ? "a list" : "arms"}: ${bare} to ${deep}`);
  }
});
