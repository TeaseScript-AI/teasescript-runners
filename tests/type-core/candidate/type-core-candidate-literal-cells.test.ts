// A collection literal's unproved cell on the candidate route, checked where the literal is built (#4461; V30 §12, ADR
// 0021 rules 1.3 and 1.7): each row's runs stated by V30 before any compiler runs, compiled in the four modes, each plan
// played as generated code, saved and resumed at every stop. A row the cut leaves under #4551 plays V30
// or is refused by name; none plays another run.

import assert from "node:assert/strict";
import test from "node:test";

import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { compileSource } from "../../../src/compiler.js";
import { parse } from "../../../src/parser.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import { mayReserve } from "../../../src/type-inference/core/admission/literals/reserve.js";
import { WorkLedger } from "../../../src/type-inference/core/budget.js";
import { checkingP } from "../../../src/type-inference/core/program.js";
import { SliceIndex } from "../../../src/type-inference/core/check-result/slice-index.js";
import { ORDERED_METHODS } from "../../../src/type-inference/core/check-result/literal-cell-checks.js";
import { ORDERED } from "../../../src/type-inference/core/check-result/literal-cell-forms.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { heard, playGenerated } from "../../helpers/generated-play/generated-play.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";
import { checksOf } from "../../helpers/type-core/type-core-candidate-setup.js";
import { DOUBLING } from "../../helpers/type-core/type-core-work.js";

const GLOBALS = ["hostValue", "hostFirst"];
const TYPE = "a literal cell whose complete type is not established";
const ORDER = "an expression whose order leaves a literal cell's check no place";
const LATER = 'function later: integer {\n  say "later", instant\n  return 2\n}\n';

type Globals = Readonly<Record<string, SerializableRuntimeValue>>;
/**
 * A run's end: what it said, then its one failure as `code@text`, its span starting at the first such text, or as `code`.
 */
type End = readonly string[];

interface Row {
  readonly name: string;
  readonly source: string;
  readonly runs: readonly (readonly [Globals, End])[];
  /** The sentence the route may refuse the row by instead (#4551); a row without one must plan. */
  readonly refusable?: string;
  /** The count of cell checks its plan carries, where the row states one. */
  readonly checks?: number;
}

/** A row whose source is its lines joined by " | ", ended by `exit`. */
const row = (
  name: string,
  lines: string,
  runs: Row["runs"],
  refusable?: string,
  checks?: number,
): Row => ({
  name,
  source: `${lines.split(" | ").join("\n")}\nexit\n`,
  runs,
  ...(refusable === undefined ? {} : { refusable }),
  ...(checks === undefined ? {} : { checks }),
});
const host = (hostValue: SerializableRuntimeValue): Globals => ({ hostValue });
const FAULT = (said: readonly string[] = []): End => [...said, "TSR058@hostValue"];

/**
 * The forms around a checked cell (`ORDERED` but its leaves, and `ORDERED_METHODS`), one row each: V30 §5's order runs
 * the cell's check as the literal is built, so a text host value fails there, before anything the form does with it.
 */
const FORMS: Readonly<Record<string, readonly [lines: string, said: string]>> = {
  listLiteral: ["let y = [1, hostValue][0] | say y, instant", "1"],
  indexExpression: ["let y = [[1, hostValue], [4, 5]][1][0] | say y, instant", "4"],
  dictLiteral: ['let y = dict {"a": 1, "b": hostValue}["a"] | say y, instant', "1"],
  objectLiteral: ["let y = ({a: [1, hostValue][0]}).a | say y, instant", "1"],
  propertyAccessExpression: ["let y = ({a: [1, hostValue][0]}).a | say y, instant", "1"],
  parenthesizedExpression: ["let y = ([1, (hostValue)])[0] | say y, instant", "1"],
  unaryExpression: ["let y = -[1, hostValue][0] | say y, instant", "-1"],
  binaryExpression: ["let y = [1, hostValue][0] * 3 == 3 | say y, instant", "true"],
  unitExpression: [
    "let n = 2 | let y = [1, hostValue][0] == 1 and n s > 1 s | say y, instant",
    "true",
  ],
  angleExpression: [
    "let n = 2 | let y = [1, hostValue][0] == 1 and n deg > 1 deg | say y, instant",
    "true",
  ],
  rangeExpression: ["let r = [1, hostValue][0]..=1 | for i in r { | say i, instant | }", "1"],
  typeTestExpression: ["let y = [1, hostValue][0] is integer | say y, instant", "true"],
  contains: ["let y = [1, hostValue].contains(1) | say y, instant", "true"],
  get: ["let y = [1, hostValue].get(0, default: 1) | say y, instant", "1"],
  union: ["let y = [1].union([1, hostValue])[0] | say y, instant", "1"],
  intersection: ["let y = [1, hostValue].intersection([hostValue])[0] | say y, instant", "2"],
  difference: ["let y = [1, hostValue].difference([1])[0] | say y, instant", "2"],
};
/** `ORDERED`'s leaves: a cell's peers, the rows of `PEERS`. */
const LEAVES = [
  "identifier",
  "numberLiteral",
  "booleanLiteral",
  "nullLiteral",
  "durationLiteral",
  "regexLiteral",
];
/** A set literal keeps its base gates: its row plays V30 or is refused. */
const SET_LITERAL = "setLiteral";

// (an object literal's cell and a property access share their row)
const FORM_ROWS: readonly Row[] = [
  ...new Map(Object.entries(FORMS).map(([form, [lines, said]]) => [lines, [form, said] as const])),
].map(([lines, [form, said]]) =>
  row(`form ${form}`, lines, [
    [host(2), [said]],
    [host("x"), FAULT()],
  ]),
);

/**
 * Ruling 45601's closed list of peers that state their type, one row each; peers off it, an enclosing literal's peer
 * and a place a later store widens leave the cell under #4551. V30 §12 and ADR 0021 rules 1.3 and 1.5 type the
 * literal's place by its peers and its stores, so 2.5 enters a `number` list and text never does.
 */
const PEERS: readonly Row[] = [
  row("peer a number constant", "let y = [-1, hostValue][0] | say y, instant", [
    [host(2), ["-1"]],
    [host("x"), FAULT()],
  ]),
  row("peer a text constant", 'let y = ["a", hostValue][0] | say y, instant', [
    [host("b"), ["a"]],
    [host(2), FAULT()],
  ]),
  row("peer a boolean constant", "let y = [true, hostValue][0] | say y, instant", [
    [host(false), ["true"]],
    [host("x"), FAULT()],
  ]),
  row("peer `null` beside a number constant", "let y = [1, null, hostValue][0] | say y, instant", [
    [host(2), ["1"]],
    [host("x"), FAULT()],
  ]),
  row("peer a duration constant", "let y = [1 s, hostValue][0] == 1 s | say y, instant", [
    [host("x"), FAULT()],
  ]),
  row("peer a regex constant", "let y = [/a/, hostValue].contains(/a/) | say y, instant", [
    [host("x"), FAULT()],
  ]),
  row(
    "peer a written result (an author call: refused by the order sentence)",
    "function one: number { | return 1 | } | let y = [one(), hostValue][0] | say y, instant",
    [
      [host(2.5), ["1"]],
      [host("x"), FAULT()],
    ],
    ORDER,
  ),
  row("peer a written variable", "let n: number = 1 | let y = [n, hostValue][0] | say y, instant", [
    [host(2.5), ["1"]],
    [host("x"), FAULT()],
  ]),
  row(
    "peer a written parameter",
    "function f(p: number): number { | let q = [p, hostValue][0] | return q | } | say f(1), instant",
    [
      [host(2.5), ["1"]],
      [host("x"), FAULT()],
    ],
  ),
  row(
    "peer an element of a written list",
    "let xs: list[number] = [1] | let y = [xs[0], hostValue][0] | say y, instant",
    [
      [host(2.5), ["1"]],
      [host("x"), FAULT()],
    ],
  ),
  row(
    "peer an entry of a written dict",
    'let d: dict[string, number] = dict {"a": 1} | let y = [d["a"], hostValue][0] | say y, instant',
    [
      [host(2.5), ["1"]],
      [host("x"), FAULT()],
    ],
  ),
  row(
    "peer a result typed by every call (#3856: the analysis types `a` by its own call)",
    "function id(x) { | return x | } | let a = id(1) | let b = id(2.5) | let y = [a, hostValue][0] | say y, instant",
    [
      [host(2.5), ["1"]],
      [host("x"), FAULT()],
    ],
    TYPE,
  ),
  row(
    "an enclosing literal's peer",
    "let y = [[1, hostValue], [2.5]][0][0] | say y, instant",
    [
      [host(2.5), ["1"]],
      [host("x"), FAULT()],
    ],
    TYPE,
  ),
  row(
    "a place a later store widens",
    "let xs = [1, hostValue] | xs[0] = 2.5 | say xs[1], instant",
    [
      [host(2.5), ["2.5"]],
      [host("x"), ["TSR058"]],
    ],
  ),
  row(
    "peer an untyped variable",
    "let m = 1.5 | let y = [m, hostValue][0] | say y, instant",
    [
      [host(2.5), ["1.5"]],
      [host("x"), FAULT()],
    ],
    TYPE,
  ),
  row(
    "peer an arithmetic result on outside data (#4437's plan round 2)",
    "let ok = [1, hostValue * 3][0] == 1 | say ok, instant",
    [
      [host(1), ["true"]],
      [host(1.5), ["TSR058@hostValue * 3"]],
    ],
    TYPE,
  ),
];

/**
 * A cell that owes no check of its own: a read of a written place, which every store into it checks (V30 §13); a
 * literal an author call's written parameter takes whole owes one at its unproved cell (r4-509); and a read of a
 * written `list`, which writes no element type, owed. Their plans state their count of cell checks.
 */
const LIST = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const PROVED_ROWS: readonly Row[] = [
  ...[
    ["a written variable", "let w: integer = hostValue", "w"],
    ["a written global", "global w: integer = 0 | w = hostValue", "w"],
    ["a written list's element", "let xs: list[integer] = [0] | xs[0] = hostValue", "xs[0]"],
    [
      "a written dict's entry",
      'let xs: dict[string, integer] = dict {a: 0} | xs["a"] = hostValue',
      'xs["a"]',
    ],
  ].map(([place, store, read]) =>
    row(
      `a read of ${place}`,
      `${store} | let y = [1, ${read}][0] == 1 | say y, instant`,
      [
        [host(2), ["true"]],
        [host("x"), ["TSR058"]],
      ],
      undefined,
      0,
    ),
  ),
  row(
    "a read of a written optional list's element",
    "let xs: list[integer?] = hostValue | let y = [1, xs[0]][0] == 1 | say y, instant",
    [
      [host(LIST(2)), ["true"]],
      [host(LIST("x")), ["TSR058"]],
    ],
    undefined,
    0,
  ),
  row(
    "a read of a written unrestricted list's element",
    "let w: list = hostValue | let y = [1, w[0]][0] == 1 | say y, instant",
    [
      [host(LIST(2)), ["true"]],
      [host(LIST("x")), ["TSR058@w[0]"]],
    ],
    undefined,
    1,
  ),
  row(
    "a literal an author call's written parameter takes whole",
    "function f(d: dict[string, list[integer]]) { | return 1 | } | let r = f(dict {a: [1, hostValue], b: [2]}) | say r, instant",
    [
      [host(2), ["1"]],
      [host("x"), FAULT()],
    ],
    undefined,
    1,
  ),
];

/**
 * V30 §5's order among a region's checks, a stop before the cell, a lazy operand, a covered and an unordered region,
 * the forms that lose the cell's own value, and a cell read from outside data.
 */
const ORDER_ROWS: readonly Row[] = [
  row(
    "an index's receiver before the cell",
    "let y = hostFirst[0] == [1, hostValue][0] | say y, instant",
    [
      [{ hostFirst: { kind: "list", items: [3] }, hostValue: 2 }, ["false"]],
      [{ hostFirst: "x", hostValue: "x" }, ["TSR008@hostFirst"]],
    ],
  ),
  row(
    "the cell before an index's receiver",
    "let y = [1, hostValue][0] == hostFirst[0] | say y, instant",
    [[{ hostFirst: "x", hostValue: "x" }, FAULT()]],
  ),
  row(
    "a literal stored whole: its store's check, before a later statement",
    'let xs = [1, hostValue] | say "built", instant | say xs[0], instant',
    [
      [host(2), ["built", "1"]],
      [host("x"), ["TSR058"]],
    ],
  ),
  row(
    "a stop before the cell",
    'let ready = askChoice "Ready?" | let y = [1, hostValue][0] | say y, instant',
    [
      [host(2), ["Ready?", "[input]", "1"]],
      [host("x"), FAULT(["Ready?", "[input]"])],
    ],
  ),
  row(
    "an otherwise that takes the cell",
    "let y = null otherwise [1, hostValue][0] | say y, instant",
    [[host("x"), FAULT()]],
  ),
  row(
    "an otherwise that skips the cell",
    "let y = 1 otherwise [1, hostValue][0] | say y, instant",
    [[host("x"), ["1"]]],
  ),
  row(
    "a region a store's check covers",
    `${LATER}let xs: list[integer] = [1, hostValue, later()] | say xs[0], instant`,
    [[host(2), ["later", "1"]]],
  ),
  row(
    "a call's cell before a later call: its check runs before that call does anything (V30 §5)",
    `function give { | return hostValue | } | ${LATER}let xs: list[integer] = [give(), later()] | say xs[0], instant`,
    [
      [host(1), ["later", "1"]],
      [host("x"), ["TSR058@give()"]],
    ],
  ),
  row(
    "a `+` over the cell's own value, before a store's check",
    "let n: integer = [1, hostValue][1] + 1 | say n, instant",
    [
      [host(2), ["3"]],
      [host("x"), FAULT()],
    ],
  ),
  row(
    "a cell read by index from an untyped copy of outside data",
    "let v = hostFirst | let y = [1, v[0]][0] | say y, instant",
    [
      [{ hostFirst: { kind: "list", items: [2] } }, ["1"]],
      [{ hostFirst: { kind: "list", items: ["x"] } }, ["TSR058@v[0]"]],
    ],
  ),
  row(
    "a dict literal's known key that a later computed key may replace (V30 §40)",
    'let y = dict {"a": hostValue, [hostFirst]: 2}["a"] | say y, instant',
    [
      [{ hostFirst: "b", hostValue: 3 }, ["3"]],
      [{ hostFirst: "a", hostValue: "x" }, FAULT()],
    ],
  ),
  row("a unary operator over the cell's own value", "let y = -[1, hostValue][1] | say y, instant", [
    [host(2), ["-2"]],
    [host("x"), FAULT()],
  ]),
  row(
    "a region with an author call after the cell",
    `${LATER}let y = [1, hostValue][0] == later() | say y, instant`,
    [
      [host(2), ["later", "false"]],
      [host("x"), FAULT()],
    ],
    ORDER,
  ),
  row(
    "a cell in a set literal",
    "let y = set[1, hostValue].contains(1) | say y, instant",
    [
      [host(2), ["true"]],
      [host("x"), FAULT()],
    ],
    "any",
  ),
];

/**
 * One play of the generated code, saved and resumed at every stop (`fork` on a fork of each save): what it said and
 * asked (`heard`), then its one failure.
 */
async function played(
  plan: InstructionPlan,
  globals: Globals,
  fork: boolean,
): Promise<End | string> {
  const events: InterpreterEvent[] = [];
  const { ended } = await playGenerated({
    plan,
    fresh: { seed: 7, globals: { hostValue: null, hostFirst: null, ...globals } },
    play: "first",
    restoreAtStops: true,
    forkAtStops: fork,
    forkRestored: fork,
    events,
  });
  const said = heard(events);
  const faults = events.flatMap((event) =>
    event.kind === "runtimeFailure" ? [`${event.code}@${event.span.start.offset}`] : [],
  );
  if (ended === "halted" && faults.length === 0) return said;
  if (ended === "failed" && faults.length === 1) return [...said, faults[0]!];
  return `ended ${ended}, failed ${faults.join(" ")}`;
}

/** The route's plan of a row, alike in the four modes, or the sentence it refuses the row by. */
function routed(source: string): { readonly plan: InstructionPlan } | { readonly refused: string } {
  const files = [{ path: "main.tease", source }];
  const publish = () => publishedRoute(files, GLOBALS);
  const each = MODES.map((mode, at) =>
    inMode(mode, () => (at === 0 ? checkedP(source, publish) : publish())),
  );
  assert.ok(
    each.every((one) => one.text === each[0]!.text),
    `${source}: the four modes publish apart`,
  );
  const { plan, diagnostics, outside } = each[0]!;
  if (plan === "outside") return { refused: outside! };
  assert.deepEqual(
    diagnostics.filter((d) => d.severity === "error").map((d) => d.code),
    [],
    source,
  );
  return { plan: plan! };
}

/** Each row's route answer against its runs, every row's mismatch listed. */
async function judged(rows: readonly Row[]): Promise<void> {
  const wrong: string[] = [];
  for (const { name, source, runs, refusable, checks } of rows) {
    const route = routed(source);
    if ("refused" in route) {
      if (refusable !== "any" && route.refused !== refusable)
        wrong.push(`${name}: refused, ${route.refused}`);
      continue;
    }
    const carried = JSON.stringify(route.plan).match(/"cellCheck":/gu)?.length ?? 0;
    if (checks !== undefined && carried !== checks)
      wrong.push(`${name}: ${carried} cell checks, not ${checks}`);
    for (const [globals, end] of runs)
      for (const fork of source.includes("ask") ? [false, true] : [false]) {
        const expected = end.map((said) =>
          said.replace(/@(.*)$/u, (_, at: string) => `@${source.indexOf(at)}`),
        );
        // (a failure stated without a site is judged by its code)
        const ran = await played(route.plan, globals, fork);
        const actual =
          typeof ran === "string"
            ? ran
            : ran.map((said, at) =>
                end[at]?.includes("@") === false ? said.replace(/@\d+$/u, "") : said,
              );
        if (JSON.stringify(actual) !== JSON.stringify(expected))
          wrong.push(
            `${name} ${JSON.stringify(globals)}${fork ? ", forked" : ""}: ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`,
          );
      }
  }
  assert.deepEqual(wrong, []);
}

test("each form around a checked cell plays V30's run, and every form of the closed list has its row", async () => {
  assert.deepEqual(
    [...Object.keys(FORMS), ...LEAVES, SET_LITERAL].sort(),
    [...ORDERED, ...ORDERED_METHODS].sort(),
  );
  await judged(FORM_ROWS);
});

test("a cell beside each peer that states its type plays V30's run; under #4551 a cell plays it or is refused", async () => {
  await judged(PEERS);
});

test("V30's order among a region's checks, at a stop, past a lazy operand, in a covered or unordered region, and where a form loses the cell's own value", async () => {
  await judged(ORDER_ROWS);
});

test("a read of a written place owes no cell's check; a literal an author's written parameter takes and a written `list`'s element do", async () => {
  await judged(PROVED_ROWS);
});

/**
 * #4551 (V30 §12): a list an element read takes, at once or through an untyped `let`, holding an outside value beside
 * written numbers alone, checks the outside value once where the list is built, by the kind its peers give. A literal
 * with any other peer (ruling 140490, #7496), an identity call's (#3856) among them, keeps the base's answer.
 */
const RESERVED_ROWS: readonly Row[] = [
  row(
    "a selected list beside a written fraction",
    "let y = [hostValue, 2.5][0] | say y, instant",
    [
      [host(2), ["2"]],
      [host(2.5), ["2.5"]],
      [host("x"), FAULT()],
    ],
    undefined,
    1,
  ),
  row(
    "a kept list beside a written whole number",
    "let h = [2, hostValue] | say h[1], instant",
    [
      [host(3), ["3"]],
      [host(2.5), FAULT()],
      [host("x"), FAULT()],
    ],
    undefined,
    1,
  ),
  row(
    "single-element lists along one path",
    "let y = [[hostValue], [7], [2.5]][0][0] | say y, instant",
    [
      [host(2.5), ["2.5"]],
      [host("x"), FAULT()],
    ],
  ),
];

test("#4551: a list an element read takes checks its outside value once where it is built, by its peers' kind", async () => {
  await judged(RESERVED_ROWS);
});

/** `publish`'s result, where guard P leaves out no literal the checker would reserve (design report 137938). */
function checkedP<T>(source: string, publish: () => T): T {
  const { result, leftOut } = checkingP(publish);
  assert.deepEqual(
    leftOut.filter((stores) => stores > 0),
    [],
    `${source}: guard P leaves out a literal the checker reserves`,
  );
  return result;
}

/** The TSV041 warnings of a source written as lines joined by " | ". */
function cellWarnings(lines: string) {
  const source = `${lines.split(" | ").join("\n")}\nexit\n`;
  return checkedP(source, () =>
    publishedRoute([{ path: "main.tease", source }], GLOBALS),
  ).diagnostics.filter((d) => d.code === "TSV041");
}

test("#4551: a reserved cell's warning names the value, its list's kind and the outside source, with a fix that keeps it checked; any other cell's keeps the general sentence", () => {
  assert.deepEqual(
    cellWarnings("let h = hostValue | let y = [h, 2.5][0] | say y, instant").map((d) => d.message),
    [
      "'h' may be a value of another type than this list holds here, a number. If it is, the Tease stops with an " +
        "error at this line. Give it a type first, as in 'let checked: number = h', and use 'checked' here. 'h' " +
        "gets its value from 'hostValue', which comes from outside the script.",
    ],
  );
  // (a cell no reservation names keeps the general sentence)
  assert.deepEqual(
    cellWarnings("say [hostValue, 1], instant").map((d) => d.message),
    [
      "This value may be of another type than its collection holds here, so it is checked when the script " +
        "runs. Write the collection's type, with a union to keep both, or give this value a type.",
    ],
  );
  // (a nested cell is named at the literal that holds it, so its warning names where an alias's value comes from)
  assert.deepEqual(
    cellWarnings(
      "let outside = hostValue | let offers = [[2.5], [outside]] | say offers[1][0], instant",
    ).map((d) =>
      d.message.endsWith(
        "'outside' gets its value from 'hostValue', which comes from outside the script.",
      ),
    ),
    [true],
  );
});

test("#4551: a reserved cell's warning stands where its value goes on into an untyped parameter; a warning or a store in code no run reaches takes no place of the same value's warning where it runs", () => {
  assert.deepEqual(
    [
      "function show(x) { say x, instant } | show([2.5, hostValue][1])",
      "repeat 0 { | say [hostValue, 2.5][1] | } | say [hostValue, 2.5][0]",
      'if false { let n: integer = hostValue } | let x = [1, hostValue][1] | repeat x { say "done", instant }',
    ].map((lines) => cellWarnings(lines).map((d) => d.span.start.line)),
    [[1], [3], [1]],
  );
});

test("#4551: a literal an identity call stands in keeps the base's answer: the list's store check and the warning where its selection indexes (#3856)", () => {
  const source =
    "function relay(x) { return x }\nlet h = [relay(1), hostValue]\nlet k = h[0]\nsay [0, 1, 2][k], instant\n" +
    "let spare = relay(2.5)\nexit\n";
  const { plan, diagnostics } = publishedRoute([{ path: "main.tease", source }], GLOBALS);
  assert.ok(plan !== null && plan !== "outside", "a plan");
  assert.deepEqual(
    {
      diagnostics: diagnostics.map((d) => `${d.severity} ${d.code}@${d.span.start.line}`),
      stores: checksOf(plan),
    },
    // (as `main` gives it: the list's store check, the cell's warning and the warning where `k` indexes)
    { diagnostics: ["warning TSV041@1", "warning TSV043@3"], stores: ["31:60 list<integer>"] },
  );
});

test("#4551: a source without a host value's read, or without a list an element read takes at once or an untyped `let` starts with, is not scanned for reserved cells", () => {
  const scanned = (lines: string): boolean => {
    const { program } = parse(`${lines.split(" | ").join("\n")}\nexit\n`);
    return mayReserve(new SliceIndex([program]), new Set(GLOBALS));
  };
  assert.deepEqual(
    ["let y = [1, 2][0] | say y, instant", "say [1, hostValue], instant"].map(scanned),
    [false, false],
  );
});

/** A dict of outside data whose `slot` holds `value`, read through a written union (`POOL`). */
const slot = (value: SerializableRuntimeValue): Globals => ({
  hostFirst: { kind: "dict", entries: [{ key: "slot", value }] },
});
const POOL = "let pool: dict[string, integer|string|null] = hostFirst";
const READ = 'TSR058@pool["slot"]';

/**
 * The cell rule's closed set (r4-509), one row for each part a wrong rule would break: where the receiving type is
 * established a misfit stops at its cell and a fitting value saves; anywhere else the base's answer stands.
 */
const RULE_ROWS: readonly Row[] = [
  row(
    "a copy of a written union decides nothing beside a peer that does",
    `${POOL} | save [7, pool["slot"]] as "r" | say "saved", instant`,
    [
      [slot(31), ["saved"]],
      [slot(null), ["saved"]],
      [slot("x"), [READ]],
    ],
  ),
  row(
    "a number the copy may hold widens a whole number",
    'let pool: dict[string, number|string] = hostFirst | save [7, pool["slot"]] as "r" | say "saved", instant',
    [
      [slot(2.5), ["saved"]],
      [slot("x"), [READ]],
    ],
  ),
  row(
    "a path no peer decides is open: outside data beside the copy",
    `${POOL} | save [pool["slot"], hostValue] as "r" | say "saved", instant`,
    [[{ ...slot(31), hostValue: true }, ["saved"]]],
  ),
  row(
    "an inner literal's cell beside a sibling: its own `null` fits",
    `${POOL} | save [[pool["slot"], 7], [8]] as "r" | say "saved", instant`,
    [
      [slot(null), ["saved"]],
      [slot("x"), [READ]],
    ],
  ),
  row(
    "a written place's type along the cell's path, before a later call",
    `${LATER}${POOL} | let xs: list[integer] = [pool["slot"], later()] | say "built", instant`,
    [
      [slot(3), ["later", "built"]],
      [slot("x"), [READ]],
    ],
  ),
  row(
    "a written union keeps both kinds",
    `${POOL} | let xs: list[integer|string] = [7, pool["slot"]] | say "built", instant`,
    [[slot("x"), ["built"]]],
  ),
  row(
    "a written open element leaves the cell as the base has it",
    'let xs: list[list] = [[7, hostValue]] | say "built", instant',
    [[host(2.5), ["built"]]],
  ),
  row("a `let` no code writes again", 'let xs = [7, hostValue] | say "built", instant', [
    [host(3), ["built"]],
    [host("x"), FAULT()],
  ]),
  row(
    "a `let` a later whole store widens keeps the base's answer",
    'let xs = [[7, hostValue]] | say "built", instant | xs = [[1.5, null]]',
    [
      [host(2.5), ["built"]],
      [host(null), ["built"]],
    ],
  ),
  row(
    "a `let` a later change in place widens keeps the base's answer",
    'let xs = [7, hostValue] | xs.add(1.5) | say "built", instant',
    [[host(2.5), ["built"]]],
  ),
  row("a literal no place keeps, inline", 'say [9, hostValue], instant | say "after", instant', [
    [host(3), ["[9, 3]", "after"]],
    [host("x"), FAULT()],
  ]),
  row(
    "a carrier keeps the base's answer",
    'let xs = [7, hostValue] + [] | xs = [1.5] | say "built", instant',
    [[host(2.5), ["built"]]],
  ),
  row(
    "a copy's receiver keeps the base's answer",
    `${POOL} | save [7, pool["slot"]].union([8]) as "r" | say "saved", instant`,
    [[slot("x"), ["saved"]]],
  ),
  row(
    "a dict's `values` keeps the base's answer",
    `${POOL} | save dict{"a": 7, "b": pool["slot"]}.values as "r" | say "saved", instant`,
    [[slot("x"), ["saved"]]],
  ),
  row(
    "a record's field named `values` is a property read",
    'save ({values: [70, hostValue]}).values as "r" | say "saved", instant',
    [
      [host(71), ["saved"]],
      [host("late"), FAULT()],
    ],
  ),
  row(
    "a speaker's custom property, beside a store into an object's property of its name (#4557)",
    'speaker guide { tags: [7, hostValue] } | let bag = { tags: [7] } | bag.tags[0] = 1.5 | say "built", instant',
    [
      [host(3), ["built"]],
      [host("x"), FAULT()],
    ],
  ),
  row(
    "a speaker's custom property that copies a global a later store widens keeps the base's answer (V30 §12)",
    'global low = 7 | speaker guide { tags: [low, hostValue] } | say "built", instant | low = 1.5',
    [[host(2.5), ["built"]]],
  ),
  row(
    "a speaker's built-in name list, which its setter checks",
    'speaker guide { petNames: ["pet", hostValue] } | say "built", instant',
    [[host("x"), ["built"]]],
    undefined,
    0,
  ),
  ...[
    ["below it", "[7, hostValue]", "guide.tags[0] = 1.5"],
    [
      "through the result of a function that gives a bare list",
      "[7, hostValue]",
      "function team: list { | return [guide] | } | let who = team()[0] | who.tags[0] = 1.5",
    ],
    ["into a part", "{ low: [7, hostValue] }", "guide.tags.low = [1.5]"],
  ].map(([name, start, store]) =>
    row(
      `a speaker's custom property a later store widens keeps the base's answer: ${name} (V30 §15)`,
      `speaker guide { tags: ${start} } | ${store} | say "built", instant`,
      [[host(2.5), ["built"]]],
    ),
  ),
  row(
    "a speaker's custom property a later add widens keeps the base's answer (V30 §15)",
    'speaker guide { tags: [7, hostValue] } | guide.tags.add(1.5) | say "built", instant',
    [[host(2.5), ["built"]]],
    "an add to a list or set other than one started empty and changed only by its own adds",
  ),
  row(
    "a value the analysis does not model keeps the base's answer: a copy of `remove`'s `null`",
    'let b = showPermanentButton "Stop" { | } | let removed = b.remove() | save [removed, 7] as "r" | say "saved", instant',
    [[host(3), ["saved"]]],
  ),
  row(
    "a value the analysis does not model keeps the base's answer: an open list's element a function returns",
    'let xs: list = [null] | let both = xs + [7] | function read { | return both[0] | } | save [read(), 8] as "r" | say "saved", instant',
    [[host(3), ["saved"]]],
  ),
  row(
    "a literal under records' fields alone decides its own cells",
    `${POOL} | save {a: [pool["slot"], 7], b: [7]} as "r" | say "saved", instant`,
    [
      [slot(31), ["saved"]],
      [slot("x"), [READ]],
    ],
  ),
  row(
    "a load whose default is outside data, beside a number (#8056)",
    'say "first", instant | save [1, load("k", default: hostValue)] as "r" | say "saved", instant',
    [
      [host(2), ["first", "saved"]],
      [host("x"), ["first", "TSR058@load("]],
    ],
  ),
  row(
    "a load whose default holds a value the analysis does not model leaves another field's check (#8056)",
    'let xs: list = [null] | let cached = xs + [5] | save {scores: [1, hostValue], parts: [[2], load("k", default: [cached[0]])]} as "r" | say "saved", instant',
    [
      [host(3), ["saved"]],
      [host("x"), FAULT()],
    ],
  ),
  row(
    "a load whose default holds a known null beside a list of numbers keeps the base's answer (#8056)",
    'save {scores: [1, hostValue], parts: [[2], load("k", default: [null])]} as "r" | say "saved", instant',
    [
      [host(3), ["saved"]],
      [host("x"), FAULT()],
    ],
  ),
  row(
    "a duration in code that cannot run, beside outside data in a list of numbers (#8056)",
    'if false { | let xs: list[number] = [hostValue, 5 s] | } | say "played", instant',
    [[host("x"), ["played"]]],
  ),
  row(
    "a load under a computed key is checked, also where its default is a known list (#8056)",
    'let id = "a" | save [[2], load("toys.${id}", default: [hostValue])] as "r" | say "saved", instant',
    [
      [host(3), ["saved"]],
      [host("x"), ["TSR058@load("]],
    ],
  ),
  row(
    "a load under a computed key beside a load whose default holds a known null keeps the base's answer (#8334)",
    'let id = "a" | save [[3], load("k", default: [null]), load(id, default: [null])] as "r" | say "saved", instant',
    [[host(3), ["saved"]]],
  ),
  row(
    "a load inside a list beside a load whose default holds a known null keeps the base's answer (#8334)",
    'let id = "a" | save [[3, load(id, default: hostValue)], load("k", default: [null])] as "r" | say "saved", instant',
    [[host(null), ["saved"]]],
  ),
  row(
    "a load around a load whose default holds a known null keeps the base's answer (#8334)",
    'let id = "a" | save [[[3], load("k", default: [null])], load(id, default: [[null]])] as "r" | say "saved", instant',
    [[host(3), ["saved"]]],
  ),
  row(
    "a load beside a variable that holds such a load gets no check, and the variable keeps its own (#8334)",
    'let id = "a" | let p = load("k", default: [null]) | save [[3], p, load(id, default: [null])] as "r"',
    [[host(3), ["TSR058@p, load("]]],
    undefined,
    1,
  ),
  row(
    "a load in another field than such a load is checked (#8056)",
    'let id = "a" | save {a: [[3], load("k", default: [null])], b: [1, load(id, default: hostValue)]} as "r" | say "saved", instant',
    [
      [host(3), ["saved"]],
      [host("x"), ["TSR058@load(id, default: hostValue)"]],
    ],
  ),
  row(
    "a load beside a variable whose list the literal's type proves is checked (#8056)",
    'let id = "a" | let p = [4] | save [[3], p, load(id, default: [hostValue])] as "r" | say "saved", instant',
    [
      [host(3), ["saved"]],
      [host("x"), ["TSR058@load("]],
    ],
  ),
  row(
    "in a written place, whose type no peer decides, a load beside such a variable is checked (#8056)",
    'let id = "a" | let p = load("k", default: []) | let xs: list[list[integer]] = [[3], p, load(id, default: [hostValue])] | say "saved", instant',
    [
      [host(3), ["saved"]],
      [host("x"), ["TSR058@load(id"]],
    ],
  ),
];

test("the cell rule checks a cell only where its receiving type is established at its whole path (r4-509)", async () => {
  await judged(RULE_ROWS);
});

test("a load without its default in a literal keeps its one error (#8056)", () => {
  const { diagnostics } = compileSource('save [1, load("k")] as "r"\nexit\n');
  assert.deepEqual(
    diagnostics.map(({ code }) => code),
    ["TSV020"],
  );
});

const NPOOL = "let pool: dict[string, number|string|null] = hostFirst";
const SPOOL = "let pool: dict[string, number|string] = hostFirst";
const SAVED = 'save out as "r" | ';
/** `NPOOL`'s outside data with `a` and `b`. */
const slots = (a: SerializableRuntimeValue, b: SerializableRuntimeValue): Globals => ({
  hostFirst: {
    kind: "dict",
    entries: [
      { key: "a", value: a },
      { key: "b", value: b },
    ],
  },
});

/**
 * A literal `let` other code writes (#6363, V30 §12): its writes' literals and written numbers decide its type, and each
 * occurrence of outside data a write brings, alone or in a record copy, stops on a misfit where its path is decided; a
 * write or value outside that set, a source read elsewhere, or a written declaration, keeps the base's answer.
 */
const PLACE_ROWS: readonly Row[] = [
  row(
    "a later whole store widens and makes optional: the issue's script",
    `${NPOOL} | let out = [7, pool["slot"]] | ${SAVED}out = [1.5, null] | say "stored", instant`,
    [
      [slot(2.5), ["stored"]],
      [slot(null), ["stored"]],
      [slot("x"), [READ]],
    ],
  ),
  ...[
    ["a list's add", '[7, pool["slot"]]', "out.add(1.5)"],
    ["a set's add", 'set[7, pool["slot"]]', "out.add(1.5)"],
    ["a dict's store", 'dict{a: 7, b: pool["slot"]}', 'out["c"] = 1.5'],
  ].map(([name, start, store]) =>
    row(
      `a scalar literal widens it: ${name}`,
      `${NPOOL} | let out = ${start} | ${SAVED}${store} | say "stored", instant`,
      [
        [slot(2.5), ["stored"]],
        [slot(null), [READ]],
      ],
    ),
  ),
  ...["-7", "-(3 + 4)", "7 * 2"].map((beside) =>
    row(
      `a number written through signs and arithmetic decides as its literal does: ${beside}`,
      `${NPOOL} | let out = [${beside}, pool["slot"]] | out.reverse() | ${SAVED}say "stored", instant`,
      [
        [slot(3), ["stored"]],
        [slot(2.5), [READ]],
        [slot("x"), [READ]],
      ],
    ),
  ),
  ...[
    ["beside it", "id(2.5)", 'let out = [-7, id(3), pool["slot"]]'],
    [
      "in a copied record",
      "id({n: 2.5, m: 2.5})",
      'let r = id({n: pool["slot"], m: -7}) | let out = [{n: 1, m: 2}, r]',
    ],
  ].map(([where, other, start]) =>
    row(
      `another call may widen the place of a signed number with an identity call ${where} (V30 §11)`,
      `function id(x) { | return x | } | let wide = ${other} | ${NPOOL} | ${start} | out.reverse() | ${SAVED}say "stored", instant`,
      [[slot(2.5), ["stored"]]],
    ),
  ),
  row(
    "a field's store widens that field, not its sibling",
    `${NPOOL} | let out = {xs: [7, pool["a"]], ys: [8, pool["b"]]} | ${SAVED}out.xs = [1.5] | say "stored", instant`,
    [
      [slots(2.5, 3), ["stored"]],
      [slots(null, 3), ['TSR058@pool["a"]']],
      [slots(3, 2.5), ['TSR058@pool["b"]']],
    ],
  ),
  row(
    "only a later store decides",
    `${NPOOL} | let out = [pool["slot"]] | ${SAVED}out.add(5) | say "stored", instant`,
    [
      [slot(3), ["stored"]],
      [slot(2.5), [READ]],
    ],
  ),
  row(
    "a later add brings the copy, checked against the start's kind",
    `${NPOOL} | let out = [7] | out.add(pool["slot"]) | ${SAVED}say "stored", instant`,
    [
      [slot(3), ["stored"]],
      [slot(2.5), [READ]],
    ],
  ),
  row(
    "a removal and a reorder bring no value",
    `${NPOOL} | let out = [7, pool["slot"], 8] | ${SAVED}out.removeAt(0) | out.reverse() | say "stored", instant`,
    [[slot(2.5), [READ]]],
  ),
  row(
    "each occurrence of outside data is checked",
    `${NPOOL} | let out = [7, pool["a"]] | out.add(pool["b"]) | ${SAVED}say "stored", instant`,
    [
      [slots(3, 4), ["stored"]],
      [slots(2.5, 4), ['TSR058@pool["a"]']],
      [slots(3, 2.5), ['TSR058@pool["b"]']],
    ],
  ),
  row(
    "a record copy owes its outside data's check",
    `${NPOOL} | let a = {count: pool["slot"]} | let b = {count: "six"} | let out = [a] | out.add(b) | ${SAVED}say "stored", instant`,
    [
      [slot("text"), ["stored"]],
      [slot(31), ["TSR058@a]"]],
    ],
  ),
  row(
    "a read a test narrows keeps the base's answer",
    `${NPOOL} | let out = [7, pool["slot"]] | ${SAVED}if pool["slot"] is number { | out = [pool["slot"]] | } | say "stored", instant`,
    [[slot(2.5), ["stored"]]],
  ),
  row(
    "outside data decides nothing",
    `${NPOOL} | let out = [7, pool["slot"]] | ${SAVED}out.add(hostValue) | say "stored", instant`,
    [
      [{ ...slot(3), hostValue: 4 }, ["stored"]],
      [{ ...slot(2.5), hostValue: 4 }, [READ]],
    ],
  ),
  row(
    "a declaration with a written type keeps its own check",
    `${NPOOL} | let out: dict[string, integer|string] = dict{"a": 1} | out["n"] = pool["slot"] | ${SAVED}say "stored", instant`,
    [[slot("x"), ["stored"]]],
  ),
  row(
    "a contributor outside the set keeps the base's answer for the whole place: a call",
    `function half { | return 1.5 | } | ${NPOOL} | let out = [7, pool["slot"]] | ${SAVED}out.add(half()) | say "stored", instant`,
    [[slot(2.5), ["stored"]]],
  ),
  row(
    "a written union a known value narrows keeps the base's answer",
    `${NPOOL} | let s: dict[string, number|string|null] = dict{"p": 1.5} | let out = [7, pool["slot"]] | ${SAVED}out = [s["p"]] | say "stored", instant`,
    [[slot(3), ["stored"]]],
  ),
  row(
    "a source a test reads keeps the base's answer: a second read after `is not string`",
    `${SPOOL} | let out = [5, pool["a"]] | if pool["b"] is not string { | out.add(pool["b"]) | } | ${SAVED}say "stored", instant`,
    [
      [slots(2.5, 4), ["stored"]],
      [slots(3, 2.5), ["stored"]],
    ],
  ),
  row(
    "a compound store keeps the base's answer: its sum may be fractional",
    `${SPOOL} | let out = [pool["slot"]] | out[0] += 1 | ${SAVED}say "stored", instant`,
    [[slot(2.5), ["stored"]]],
  ),
];

test("literal writes decide the type and open cells are checked (#6363)", async () => {
  await judged(PLACE_ROWS);
});

test("one host value gets one warning: read twice against one type, or warned inside a checked cell; two types, two", () => {
  const routeOf = (text: string) => {
    const source = `${text.split(" | ").join("\n")}\nexit\n`;
    return inMode(MODES[0]!, () => publishedRoute([{ path: "main.tease", source }], GLOBALS));
  };
  const warnings = (text: string) => routeOf(text).diagnostics.filter((d) => d.code === "TSV041");
  // (the analysis's warning at the first read, or the rule's own, says it of the second read too; the analysis's
  // warning inside a cell says it of the cell)
  for (const text of [
    'let xs: list[list[integer]] = [[7, hostValue], [8, hostValue]] | say "built", instant',
    "say [[7, hostValue], [8, hostValue]], instant",
    'let xs: list[integer] = [7, [hostValue][0]] | say "built", instant',
    'say [7, hostValue], instant | let xs: list[integer] = [7, hostValue] | say "built", instant',
  ]) {
    const found = warnings(text);
    assert.equal(found.length, 1, `${text}: ${JSON.stringify(found)}`);
  }
  const text =
    'say [7, hostValue], instant | let xs: list[number] = [1.5, hostValue] | say "built", instant';
  assert.equal(warnings(text).length, 2, text);
  // (one host value in two cells of the rule's own: against one type, one warning and both checks; two types, two)
  const own = (fields: string) => `save {a: [7, hostValue], b: [${fields}, hostValue]} as "r"`;
  const one = routeOf(own("8"));
  assert.equal(one.diagnostics.filter((d) => d.code === "TSV041").length, 1, own("8"));
  assert.equal(JSON.stringify(one.plan).match(/"cellCheck":/gu)?.length, 2, own("8"));
  assert.equal(warnings(own('"t"')).length, 2, own('"t"'));
});

test("a cell's check is validated as a type check: an unknown type is refused at its path", () => {
  const route = routed(`${FORMS.listLiteral![0].split(" | ").join("\n")}\nexit\n`);
  assert.ok("plan" in route);
  const plan: unknown = JSON.parse(JSON.stringify(route.plan));
  const pending: unknown[] = [plan];
  let checks = 0;
  for (let value = pending.pop(); value !== undefined; value = pending.pop())
    if (typeof value === "object" && value !== null)
      for (const [key, child] of Object.entries(value))
        if (key === "cellCheck") {
          checks += 1;
          Object.assign(child, { type: { kind: "nothing" } });
        } else pending.push(child);
  assert.equal(checks, 1);
  const validation = validateInstructionPlan(plan);
  assert.equal(validation.valid, false);
  assert.ok(
    validation.errors.some(
      (error) => error.code === "TSC002" && error.path.includes(".cellCheck.type"),
    ),
    JSON.stringify(validation.errors),
  );
});

test("a literal of k copies of a k-field record, stored whole, grows with the program in the four modes, not with cells × fields (#4636)", () => {
  const source = (k: number): string => {
    const names = Array.from({ length: k }, (_, i) => `frozen${i}`);
    const fields = Array.from({ length: k }, (_, i) => `v${i}: 1`);
    return [
      `let original = {${fields.join(", ")}}`,
      ...names.map((name) => `let ${name} = original`),
      `let archive = [${names.join(", ")}]`,
      "exit",
    ].join("\n");
  };
  const { charge } = WorkLedger.prototype;
  const steep = MODES.flatMap((mode) => {
    const work = (k: number): number => {
      let total = 0;
      WorkLedger.prototype.charge = function (this: WorkLedger, counter, units = 1) {
        total += units;
        charge.call(this, counter, units);
      };
      try {
        const { plan } = inMode(mode, () =>
          publishedRoute([{ path: "main.tease", source: source(k) }], GLOBALS),
        );
        assert.ok(plan !== null && plan !== "outside", `k = ${k}: plans`);
      } finally {
        WorkLedger.prototype.charge = charge;
      }
      return total;
    };
    const doubling = work(64) / work(32);
    return doubling > DOUBLING ? [`${JSON.stringify(mode)}: ${doubling.toFixed(3)}`] : [];
  });
  assert.deepEqual(steep, []);
});
