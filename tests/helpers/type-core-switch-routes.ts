import type { ConjunctionRow } from "./type-core-switch-conjunction.js";

/*
 * The route rule's twins of a `switch` (#2674): each row's `switch` beside its `if` chain,
 * `if t1 {A1} else if not (t1) and (t2) {A2} … else if not (t1) and … and not (tn) {D} else { exit }`, where the last
 * `else` ends, is entered by no value, and keeps the read off the last test's false path. The rows nest each pair under
 * six sampled holders (`OUTERS`); `judged` writes and compares them.
 */

export interface RouteSpec {
  readonly name: string;
  readonly subject: string;
  readonly shape: string;
  readonly outer: string;
  readonly inArm: boolean;
}

interface Subject {
  readonly declared: string;
  readonly switched: string;
  readonly read: string;
}

const SUBJECTS: ReadonlyMap<string, Subject> = new Map([
  [
    "variable",
    {
      declared: "let n = 1\nif hostValue is boolean { n = null }",
      switched: "n",
      read: "repeat n {}",
    },
  ],
  [
    "property",
    {
      declared: "let o = {k: 1}\nif hostValue is boolean { o.k = null }",
      switched: "o.k",
      read: "repeat o.k {}",
    },
  ],
  [
    "load",
    {
      // (the key's type, so each of the twin's loads is a read of it alone; a save on some runs, so the load varies)
      declared:
        'let typed: integer? = load("k", default: 1)\nif hostValue is number { save 1 as "k" }',
      switched: 'load("k", default: null)',
      read: 'repeat load("k", default: null) {}',
    },
  ],
  [
    "unrelated",
    {
      declared: "let n = 1\nif hostValue is boolean { n = null }\nlet o = {k: 1}",
      switched: "o",
      read: "repeat n {}",
    },
  ],
]);

/**
 * A case's head and its arm: `E` the row's way out, `P` a test of the subject that leaves by it where it is `null`,
 * `X` an inner `switch` every arm of which leaves by it (in the twin, its `if` chain).
 */
type Shape = readonly (readonly [head: string, arm: string])[];

const SHAPES: ReadonlyMap<string, { readonly cases: Shape; readonly last: string | null }> =
  new Map([
    ["case null E, default", { cases: [["null", "E"]], last: "" }],
    [
      "case null E, case 1, default",
      {
        cases: [
          ["null", "E"],
          ["1", ""],
        ],
        last: "",
      },
    ],
    ["case is integer, default E", { cases: [["is integer", ""]], last: "E" }],
    ["case null, default", { cases: [["null", ""]], last: "" }],
    ["case is not integer E", { cases: [["is not integer", "E"]], last: null }],
    [
      "case 1, case null E",
      {
        cases: [
          ["1", ""],
          ["null", "E"],
        ],
        last: null,
      },
    ],
    ["case null E, default E", { cases: [["null", "E"]], last: "E" }],
    ["case 1 P, default P", { cases: [["1", "P"]], last: "P" }],
    ["case null X, default", { cases: [["null", "X"]], last: "" }],
  ]);

/** The shapes of the unrelated subject `o`, an object: each has an arm no run enters. */
const UNRELATED: ReadonlyMap<string, { readonly cases: Shape; readonly last: string | null }> =
  new Map([
    ["case is not object", { cases: [["is not object", ""]], last: null }],
    ["case is object, default", { cases: [["is object", ""]], last: "" }],
  ]);

/** The pair's holders; `chain` is the twin's text around the pair where it differs. */
const OUTERS: ReadonlyMap<
  string,
  readonly [way: string, open: string, close: string, chain: readonly [string, string] | null]
> = new Map([
  ["top, exit", ["exit", "", "", null]],
  ["in an if arm, exit", ["exit", "if hostValue != 7 {", "}", null]],
  [
    "in a switch arm, exit",
    [
      "exit",
      'switch hostValue {\ncase 7 {\nsay "seven"\n}\ndefault {',
      "}\n}",
      ['if hostValue == 7 {\nsay "seven"\n} else if not (hostValue == 7) {', "} else {\nexit\n}"],
    ],
  ],
  ["in a loop, break", ["break", "let i = 0\nwhile i < 1 {\ni = i + 1", "}", null]],
  ["in a loop, continue", ["continue", "let i = 0\nwhile i < 1 {\ni = i + 1", "}", null]],
  ["in a function, return", ["return", "function f {", "}\nf()", null]],
]);

function testOf(head: string, s: string): string {
  if (head === "null") return `${s} == null`;
  if (head.startsWith("is ")) return `${s} ${head}`;
  return `${s} == ${head}`;
}

const nameOf = (subject: string, shape: string, outer: string, inArm: boolean): string =>
  `${subject}: ${shape}; ${outer}; ${inArm ? "read in an arm" : "read after"}`;

export function routeRow({ subject, shape, outer, inArm }: RouteSpec): ConjunctionRow {
  const { declared, switched: s, read } = SUBJECTS.get(subject)!;
  const { cases, last } = (subject === "unrelated" ? UNRELATED : SHAPES).get(shape)!;
  const [way, open, close, chain] = OUTERS.get(outer)!;
  // (a loop before the read: where the default holds, no route to the read promotes through it, #1938; the twin's
  // last `else` still keeps the read off the last test's false path)
  const reading = `say "r"\nrepeat 1 {}\n${read}`;
  const arms = [...cases.map(([, arm]) => arm), ...(last === null ? [] : [last])];
  const readAt = inArm ? arms.findLastIndex((arm) => arm !== "E" && arm !== "X") : -1;
  const inner = (twin: boolean): string =>
    twin
      ? `if hostValue == 7 {\n${way}\n} else {\n${way}\n}`
      : `switch hostValue {\ncase 7 {\n${way}\n}\ndefault {\n${way}\n}\n}`;
  const body = (arm: string, index: number, twin = false): string =>
    `{\n${arm === "E" ? way : arm === "P" ? `if ${s} == null {\n${way}\n}` : arm === "X" ? inner(twin) : `say "a${index}"`}${index === readAt ? `\n${reading}` : ""}\n}`;
  const statement = `switch ${s} {\n${cases.map(([head, arm], index) => `case ${head} ${body(arm, index)}`).join("\n")}${last === null ? "" : `\ndefault ${body(last, cases.length)}`}\n}`;
  const tests = cases.map(([head]) => testOf(head, s));
  const conditions = [
    ...tests.map((test, k) =>
      [...tests.slice(0, k).map((t) => `not (${t})`), `(${test})`].join(" and "),
    ),
    tests.map((t) => `not (${t})`).join(" and "),
  ];
  const twinArms = [...arms, ...(last === null ? [""] : [])];
  const twin = `${conditions.map((condition, k) => `${k === 0 ? "if" : "} else if"} ${condition} ${body(twinArms[k]!, k, true).slice(0, -2)}`).join("\n")}\n} else {\nexit\n}`;
  const after = inArm ? "" : `\n${reading}`;
  // (a function holds the subject's declaration too, so the writer and the use share one callable)
  const inside = outer.startsWith("in a function");
  const program = (pair: string, outerOpen: string, outerClose: string): string =>
    [
      inside ? "" : declared,
      outerOpen,
      inside ? declared : "",
      `${pair}${after}`,
      outerClose,
      "exit",
    ]
      .filter((line) => line !== "")
      .join("\n") + "\n";
  const [twinOpen, twinClose] = chain ?? [open, close];
  const source = program(statement, open, close);
  const conjunction = program(twin, twinOpen, twinClose);
  return {
    name: nameOf(subject, shape, outer, inArm),
    source,
    conjunction,
    matching: null,
    read,
    scalar: true,
  };
}

export function routeRows(): RouteSpec[] {
  const rows: RouteSpec[] = [];
  for (const subject of SUBJECTS.keys())
    for (const [shape, { cases, last }] of subject === "unrelated" ? UNRELATED : SHAPES)
      for (const outer of OUTERS.keys())
        for (const inArm of [false, true])
          if (
            !inArm ||
            [...cases.map(([, arm]) => arm), last].some(
              (arm) => arm !== null && arm !== "E" && arm !== "X",
            )
          )
            rows.push({ name: nameOf(subject, shape, outer, inArm), subject, shape, outer, inArm });
  return rows;
}
