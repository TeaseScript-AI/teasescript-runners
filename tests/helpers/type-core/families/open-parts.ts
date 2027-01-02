// The open-part family (#1749): a whole copy whose part a written type leaves open (an `object` of unknown properties,
// an element of no written type) meets a place where another store definitely holds a part below it. Each row's
// answer at the receiving store is stated from V30 §12 and V30 §13 before either compiler runs.
import type { SerializableRuntimeValue } from "../../../../src/values/value-shapes.js";

/**
 * At the receiving store: `error` (TSV041, V30 makes the contents certain and they do not fit), `check` (the warning and
 * a check there), `none` (they certainly fit, or the open part comes first and decides the place), `refused` (a
 * conflict below a possible `null` the route does not prove certain, which it declines, #1749). A row V30 makes certain
 * and the compiler may prove or not lists both.
 */
export type OpenPartAnswer = "error" | "check" | "none" | "refused";

/** A host input and whether its run passes the receiving store (`fits`) or stops there with TSR058 (`stops`). */
type OpenPartRun = readonly [Readonly<Record<string, SerializableRuntimeValue>>, "fits" | "stops"];

interface OpenPartRow {
  readonly name: string;
  readonly source: string;
  /** The receiving store's value in the source, `spanIn`'s form (`c = «a»`). */
  readonly store: string;
  readonly answers: readonly OpenPartAnswer[];
  /** Where `answers` is `check`: the runs played, each with its result at the store (in the family, one row a store). */
  readonly runs: readonly OpenPartRun[];
}

export const OPEN_PART_GLOBALS = ["hostValue", "hostFlag", "hostList", "hostCount"] as const;

const object = (n: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "object",
  properties: [{ name: "n", value: n }],
});
const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const dict = (value: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "dict",
  entries: [{ key: "k", value }],
});
/** The host runs of a value holding `{n: …}` at `shape`: an integer there stops at the store, text fits. */
const hostRuns = (
  shape: (n: SerializableRuntimeValue) => SerializableRuntimeValue,
): readonly OpenPartRun[] => [
  [{ hostValue: shape(1) }, "stops"],
  [{ hostValue: shape("text") }, "fits"],
];

/**
 * Origins of the open part: a written binding, its element, a dict value, a parameter, an iteration variable, a result.
 * `{I}` is its contents; `E` the expression copied; `close` ends what `before` opens. `hostShape` is the host value's
 * shape around `{n: …}`, `null` where the origin takes no host contents on the route (a result of host data refuses).
 */
const ORIGINS: readonly (readonly [
  name: string,
  before: string,
  expression: string,
  close: string,
  hostShape: ((n: SerializableRuntimeValue) => SerializableRuntimeValue) | null,
])[] = [
  ["object", "let w: object = {I}\n", "w", "", object],
  ["optional", "let w: object? = {I}\n", "w", "", object],
  ["list-element", "let ws: list[object] = [{I}]\n", "ws[0]", "", object],
  ["optional-element", "let ws: list[object?] = [{I}]\n", "ws[0]", "", object],
  ["dict-value", "let wd: dict[string, object] = dict{k: {I}}\n", 'wd["k"]', "", object],
  ["parameter", "function f(w: object) {\n", "w", "}\nf({I})\n", object],
  ["iteration", "let ws: list[object] = [{I}]\nfor w in ws {\n", "w", "}\n", object],
  ["result", "function mk: object { return {I} }\n", "mk()", "", null],
];

const B = 'let b = {p: {n: "text"}}\n';
/**
 * Transfers of the open part into the place, with the receiving store. `host` is false where host contents are held
 * under #4248 (a cell, a property, the place itself) and `parameter` false where the parameter origin's literal rows
 * are refused by name (an answer resting on one call's argument). The last is the control: the open part first. A
 * source starts with `id`, the function a result passes through.
 */
const TRANSFERS: readonly (readonly [
  name: string,
  body: string,
  store: string,
  host: boolean,
  parameter: boolean,
])[] = [
  ["copy", `let a = {p: E}\n${B}let c = b\nc = a\n`, "c = «a»", true, true],
  ["copy-copy", `let a = {p: E}\nlet a2 = a\n${B}let c = b\nc = a2\n`, "c = «a2»", true, true],
  ["cell", `${B}let c = b\nc = {p: E}\n`, "c = «{p: E}»", false, false],
  ["property", `${B}let c = b\nc.p = E\n`, "c.p = «E»", false, false],
  ["root", 'let b = {n: "text"}\nlet c = b\nc = E\n', "c = «E»", false, false],
  [
    "list-element-store",
    `let a = {p: E}\n${B}let xs = [b]\nxs[0] = a\n`,
    "xs[0] = «a»",
    true,
    true,
  ],
  [
    "dict-store",
    `let a = {p: E}\n${B}let d = dict{k: b}\nd["k"] = a\n`,
    'd["k"] = «a»',
    true,
    true,
  ],
  ["argument-result", `let a = {p: E}\n${B}let c = b\nc = id(a)\n`, "c = «id(a)»", true, true],
  ["open-first", `let a = {p: E}\n${B}let c = a\nc = b\n`, "c = «b»", true, true],
];

function familyRows(): OpenPartRow[] {
  const rows: OpenPartRow[] = [];
  for (const [origin, before, expression, close, hostShape] of ORIGINS)
    for (const [transfer, body, store, host, parameter] of TRANSFERS) {
      if (origin === "parameter" && !parameter) continue;
      const control = transfer === "open-first";
      // (the control once, of the first origin: the open part first decides the place whatever made it, typed as its
      // value where the compiler knows it, V30 §12, #4262)
      if (control && origin !== ORIGINS[0]![0]) continue;
      for (const [contents, value] of [
        ["literal", "{n: 1}"],
        ["host", "hostValue"],
      ] as const) {
        if (contents === "host" && (hostShape === null || !host)) continue;
        const source =
          "function id(x) { return x }\n" +
          before.replace("{I}", value) +
          body.replaceAll("E", expression) +
          close.replace("{I}", value) +
          "exit\n";
        rows.push({
          name: `${origin}, ${transfer}, ${contents}`,
          source,
          store: store.replace("E", expression),
          answers: [
            control && contents === "host" ? "none" : contents === "literal" ? "error" : "check",
          ],
          // (the runs once per receiving store, of the first origin: the others' check is the same instruction)
          runs:
            !control && contents === "host" && origin === ORIGINS[0]![0]
              ? hostRuns(hostShape!)
              : [],
        });
      }
    }
  return rows;
}

/** A written collection whose elements have no written type, below a copied property: direct and through a relay. */
function bareRows(): OpenPartRow[] {
  const rows: OpenPartRow[] = [];
  for (const [kind, receiver, literal, shape] of [
    ["list", '[{n: "text"}]', "[{n: 1}]", (n: SerializableRuntimeValue) => list(object(n))],
    [
      "dict",
      'dict{k: {n: "text"}}',
      "dict{k: {n: 1}}",
      (n: SerializableRuntimeValue) => dict(object(n)),
    ],
  ] as const)
    for (const via of ["w", "relay"])
      for (const contents of ["literal", "host"] as const)
        rows.push({
          name: `a bare ${kind}, ${via === "w" ? "direct" : "relayed"}, ${contents}`,
          source:
            `let w: ${kind} = ${contents === "literal" ? literal : "hostValue"}\nlet relay = w\n` +
            `let a = {p: ${via}}\nlet b = {p: ${receiver}}\nlet c = b\nc = a\nexit\n`,
          store: "c = «a»",
          answers: [contents === "literal" ? "error" : "check"],
          runs: contents === "host" ? hostRuns(shape) : [],
        });
  // (a bare set's element, a set literal being refused: host contents, iterated)
  rows.push({
    name: "a bare set, iterated, host",
    source:
      'let w: set = hostValue\nfor v in w {\nlet a = {p: v}\nlet b = {p: {n: "text"}}\nlet c = b\nc = a\n}\nexit\n',
    store: "c = «a»",
    answers: ["check"],
    runs: hostRuns((n) => ({ kind: "set", items: [object(n)] })),
  });
  // (a key/value loop over an unwritten copy of a bare dict: its value's part meets the place; a one-variable loop over
  // such a copy is #4259's)
  rows.push({
    name: "a bare dict's value, a key/value loop over its copy, host",
    source:
      'let w: dict = hostValue\nlet q = w\nfor k, v in q {\nlet a = {p: v}\nlet b = {p: {n: "text"}}\n' +
      "let c = b\nc = a\n}\nexit\n",
    store: "c = «a»",
    answers: ["check"],
    runs: hostRuns((n) => dict(object(n))),
  });
  return rows;
}

/**
 * A part an ancestor's `null` may leave absent: its conflict is only possible, so the route declines the store rather
 * than err (V30 §12); where the place's type above the part, written or kept through a copy, takes no `null`, the
 * conflict is certain and errs.
 */
function absenceRows(): OpenPartRow[] {
  const tail = 'let a = {p: w}\nlet b = {p: {n: "text"}}\nlet c = b\n';
  return [
    [
      "a null ancestor",
      "let w: object? = {n: 1}\nif hostFlag { w = null }\n",
      `${tail}c = a\n`,
      "c = «a»",
    ],
    [
      "a null ancestor through a call's result",
      "function identity(x) { return x }\nlet w: object? = {n: 1}\nif hostFlag { w = null }\n",
      `${tail}c = identity(a)\n`,
      "c = «identity(a)»",
    ],
    [
      "a null value stored whole",
      "let w: object? = {n: 1}\nif hostFlag { w = null }\n",
      'let c = {n: "text"}\nc = w\n',
      "c = «w»",
    ],
    [
      "a null element",
      "let w: list[object?] = [{n: 1}]\nif hostFlag { w[0] = null }\n",
      'let a = {p: w}\nlet b = {p: [{n: "text"}]}\nlet c = b\nc = a\n',
      "c = «a»",
    ],
  ]
    .map(([name, before, body, store]): OpenPartRow => ({
      name: `${name!}, by a branch`,
      source: `${before!}${body!}exit\n`,
      store: store!,
      answers: ["refused"],
      runs: [],
    }))
    .concat(
      // (a place counts the null only where its type takes one: its own, or a copy's, which widens to optional where a
      // null can reach it (V30 §12, #4262); a written non-nullable element refuses the null route too)
      (
        [
          [
            "a written non-nullable element",
            "let c: list[list[integer]] = [[1]]\n",
            "c",
            ["error"],
          ],
          [
            "a copied non-nullable element",
            "let seed: list[list[integer]] = [[1]]\nlet c = seed\n",
            "c",
            ["refused"],
          ],
          [
            "a copied non-nullable element below a property",
            "let seed: list[list[integer]] = [[1]]\nlet c = {a: seed}\n",
            "c.a",
            ["refused"],
          ],
          ["a written nullable element", "let c: list[list[integer]?] = [[1]]\n", "c", ["refused"]],
        ] satisfies readonly (readonly [string, string, string, readonly OpenPartAnswer[]])[]
      ).map(([name, place, into, answers]) => ({
        name: `${name} below a null ancestor, by a branch`,
        source: `let ws: list[string]? = ["t"]\nif hostFlag { ws = null }\n${place}${into} = [ws]\nexit\n`,
        store: `${into} = «[ws]»`,
        answers,
        runs: [],
      })),
    )
    .concat(
      {
        // (only `null` reaches the store, V30 §13 narrowing at the `while` exit: no error, though the core still holds
        // the list beside the `null`)
        name: "only a null element's list, after a while exit",
        source:
          "let c: list[integer]? = [1]\nlet a = [null]\nwhile a != null { a = null }\nc = a\nexit\n",
        store: "c = «a»",
        answers: ["refused"],
        runs: [],
      },
      {
        // (the same into a type a copy keeps and that takes `null`: the kept type proves nothing)
        name: "only a null after a while exit, into a nullable type a copy keeps",
        source:
          'let seed: list[integer]? = [1]\nlet dst = seed\nlet src: list[string]? = ["bad"]\nwhile src != null { src = null }\ndst = src\nexit\n',
        store: "dst = «src»",
        answers: ["refused"],
        runs: [],
      },
    );
}

/** An omitted typed parameter's default copied into the place, overridden or not. */
function defaultRows(): OpenPartRow[] {
  const body =
    'function f(w: object = {n: 1}) {\nlet b = {p: {n: "text"}}\nlet c = b\nlet a = {p: w}\nc = a\n}\n';
  return [
    {
      name: "a typed parameter's default",
      source: `${body}f()\nexit\n`,
      store: "c = «a»",
      answers: ["error"],
      runs: [],
    },
    {
      name: "a typed parameter's fitting argument",
      source: `${body}f({n: "fit"})\nexit\n`,
      store: "c = «a»",
      answers: ["none"],
      runs: [],
    },
    {
      name: "a typed parameter's default or a fitting argument",
      source: `${body}if hostFlag { f() } else { f({n: "fit"}) }\nexit\n`,
      store: "c = «a»",
      answers: ["check"],
      runs: [
        [{ hostFlag: true }, "stops"],
        [{ hostFlag: false }, "fits"],
      ],
    },
  ];
}

/**
 * What stands between the written binding's initializer (`{n: 1}`, an `object?`) and the copy, each row's answer at
 * `c = a` stated from V30 §13's narrowing: where V30 does not make the contents certain, the warning and the check.
 */
const CROSSING: readonly (readonly [string, string, string, readonly OpenPartAnswer[]])[] = [
  ["a say between", 'say "hi"\n', 'say "hi"\n', ["error"]],
  ["a fitting store into the binding", 'written = {n: "x"}\n', "", ["none"]],
  ["another integer stored into the binding", "written = {n: 2}\n", "", ["error"]],
  ["host data stored into the binding", "written = hostValue\n", "", ["check"]],
  ["null stored into the binding", "written = null\n", "", ["none"]],
  ["a fitting store into its part", 'written.n = "x"\n', "", ["none"]],
  ["host data stored into its part", "written.n = hostValue\n", "", ["check"]],
  ["a store into the binding after the copy", "", 'written = {n: "x"}\n', ["error"]],
  ["a store into its part after the copy", "", 'written.n = "x"\n', ["error"]],
  ["a branch storing on one side", 'if hostFlag { written = {n: "x"} }\n', "", ["check"]],
  [
    "a branch storing differently on both",
    'if hostFlag { written = {n: "x"} } else { written = {n: 2} }\n',
    "",
    ["check"],
  ],
  [
    "a branch fitting on both",
    'if hostFlag { written = {n: "x"} } else { written = {n: "y"} }\n',
    "",
    ["none", "check"],
  ],
  [
    "a test narrowing n to an integer",
    "written = hostValue\nif written != null and written.n is integer {\n",
    "",
    ["error", "check"],
  ],
  [
    "a test narrowing n to text",
    "written = hostValue\nif written != null and written.n is string {\n",
    "",
    ["none"],
  ],
  ["a test of another value", "written = hostValue\nif hostFlag {\n", "", ["check"]],
  ["a while that may not run", 'while hostFlag { written = {n: "x"}\nbreak }\n', "", ["check"]],
  ["a while true with break", 'while true { written = {n: "x"}\nbreak }\n', "", ["none"]],
  [
    "a while left by its condition",
    'let i = 0\nwhile i < 2 { written = {n: "x"}\ni += 1 }\n',
    "",
    ["check"],
  ],
  ["a for over a literal list", 'for v in [1, 2] { written = {n: "x"} }\n', "", ["none", "check"]],
  ["a repeat", 'repeat 2 { written = {n: "x"} }\n', "", ["none", "check"]],
  ["a for over an empty list", 'for v in [] { written = {n: "x"} }\n', "", ["error", "check"]],
  ["a for over a host list", 'for v in hostList { written = {n: "x"} }\n', "", ["check"]],
  ["a repeat of a host count", 'repeat hostCount { written = {n: "x"} }\n', "", ["check"]],
  ["a while false", 'while false { written = {n: "x"} }\n', "", ["error", "check"]],
  [
    "a break before the store",
    'while true { break\nwritten = {n: "x"} }\n',
    "",
    ["error", "check"],
  ],
  [
    "a continue on a flag",
    'for v in [1, 2] { if hostFlag { continue }\nwritten = {n: "x"} }\n',
    "",
    ["check"],
  ],
  ["a loop storing integers", "for v in [1, 2] { written = {n: v} }\n", "", ["error"]],
  ["a call that stores", 'function change { written = {n: "x"} }\nchange()\n', "", ["check"]],
  [
    "a call that may store",
    'function change { if hostFlag { written = {n: "x"} } }\nchange()\n',
    "",
    ["check"],
  ],
  ["an unrelated call", 'function other { say "hi" }\nother()\n', "", ["error", "check"]],
  [
    "a call between the copy and its store",
    "",
    'function change { written = {n: "x"} }\nchange()\n',
    ["error"],
  ],
  [
    "a copy of the binding, then a store into it",
    'let w2 = written\nwritten = {n: "x"}\n',
    "",
    ["none"],
  ],
];

/** Representative branch and loop rows of the crossing that a run takes either way, each run's result at `c = a`. */
const CROSSING_RUNS: Readonly<Record<string, readonly OpenPartRun[]>> = {
  "a branch storing on one side": [
    [{ hostFlag: true }, "fits"],
    [{ hostFlag: false }, "stops"],
  ],
  "a while that may not run": [
    [{ hostFlag: true }, "fits"],
    [{ hostFlag: false }, "stops"],
  ],
  "a continue on a flag": [
    [{ hostFlag: true }, "stops"],
    [{ hostFlag: false }, "fits"],
  ],
  "a for over a host list": [
    [{ hostList: list() }, "stops"],
    [{ hostList: list(1) }, "fits"],
  ],
  "a call that may store": [
    [{ hostFlag: true }, "fits"],
    [{ hostFlag: false }, "stops"],
  ],
};

function crossingRows(): OpenPartRow[] {
  const rows: OpenPartRow[] = CROSSING.map(([name, before, between, answers]) => ({
    name: `crossing: ${name}`,
    source:
      "let written: object? = {n: 1}\n" +
      before +
      "let a = {p: written}\n" +
      between +
      'let b = {p: {n: "text"}}\nlet c = b\nc = a\n' +
      (before.trimEnd().endsWith("{") ? "}\n" : "") +
      "exit\n",
    store: "c = «a»",
    answers,
    runs: CROSSING_RUNS[name] ?? [],
  }));
  const inLoop = (stored: string): string =>
    "function run {\nlet written: object? = {n: 1}\nfor v in [1, 2] { if hostFlag { return }\n" +
    `written = ${stored} }\nlet a = {p: written}\nlet b = {p: {n: "text"}}\nlet c = b\nc = a\n}\nrun()\nexit\n`;
  rows.push(
    {
      name: "crossing: a return out of a loop storing a fit",
      source: inLoop('{n: "x"}'),
      store: "c = «a»",
      answers: ["none", "check"],
      runs: [],
    },
    {
      name: "crossing: a return out of a loop storing another integer",
      source: inLoop("{n: 2}"),
      store: "c = «a»",
      answers: ["error", "check"],
      runs: [],
    },
  );
  return rows;
}

/** The family's origins and transfers by name, for the check that every admitted combination is generated. */
export const OPEN_PART_AXES = {
  origins: ORIGINS.map(([name]) => name),
  transfers: TRANSFERS.map(([name]) => name),
};

/**
 * A `number` at an `integer` place below a possible `null`: declined as the other unproved conflicts below a possible
 * `null` are (`absenceRows`); an outside list keeps its check.
 */
function numericRows(): OpenPartRow[] {
  return [
    {
      name: "a number below a null ancestor at an integer place, by a branch",
      source:
        "let a: list[number]? = [2.0]\nif hostFlag { a = null }\nlet c: list[integer]? = [1]\nc = a\nexit\n",
      store: "c = «a»",
      answers: ["refused"],
      runs: [],
    },
    {
      name: "a number list beside a null member at an integer place",
      source:
        "let a: list[list[number]?] = [null, [2.0]]\nlet c: list[list[integer]?] = [[1]]\nc = a\nexit\n",
      store: "c = «a»",
      answers: ["refused"],
      runs: [],
    },
    {
      name: "a number below a null ancestor at an integer element, by index",
      source:
        "let a: list[number]? = [2.0]\nif hostFlag { a = null }\nlet c: list[list[integer]?] = [[1]]\nc[0] = a\nexit\n",
      store: "c[0] = «a»",
      answers: ["refused"],
      runs: [],
    },
    {
      name: "an outside list at an integer place",
      source: "let a: list = hostValue\nlet c: list[integer]? = [1]\nc = a\nexit\n",
      store: "c = «a»",
      answers: ["check"],
      runs: [
        [{ hostValue: { kind: "list", items: [2] } }, "fits"],
        [{ hostValue: { kind: "list", items: [2.5] } }, "stops"],
      ],
    },
  ];
}

export const OPEN_PART_ROWS: readonly OpenPartRow[] = [
  ...familyRows(),
  ...bareRows(),
  ...defaultRows(),
  ...absenceRows(),
  ...numericRows(),
  ...crossingRows(),
];
