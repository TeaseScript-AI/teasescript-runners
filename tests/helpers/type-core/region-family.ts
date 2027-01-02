// The generated family of a function answered per call (#2768, `src/type-inference/core/region/README.md`): where its
// calls stand, how an actual is passed, the two calls' facts, the widening and the producers, each row with V30's
// answer stated from the language text (V30 §§3, 4, 11, 12, 17) and the route's answer from the claim, before any run.

import type { Row, Run } from "./direct-requirements.js";

/**
 * A row and the route's answer to it, as `per-call-route.ts` names it: `p` a plan, `e` errors. A row the claim leaves
 * out plans with the answer over all calls; one V30 makes an error that plans so has its warning and check (#2720).
 */
export interface RegionRow {
  readonly row: Row;
  readonly answer: "p" | "e";
  /** The axes it stands at, for sampling. */
  readonly axes: string;
}

/** A call's actual: its source and the line `local + local` says of it, `null` where V30 §4 makes that an error. */
interface Actual {
  readonly name: string;
  readonly source: string;
  readonly said: string | null;
  /** Whether it proves a fact (a literal, parentheses unwrapped). */
  readonly fact: boolean;
}

const INTEGER: Actual = { name: "integer", source: "3", said: "6", fact: true };
const OTHER_INTEGER: Actual = { name: "other integer", source: "4", said: "8", fact: true };
const NUMBER: Actual = { name: "number", source: "2.5", said: "5", fact: true };
const TEXT: Actual = { name: "text", source: '"x"', said: "xx", fact: true };
const BOOLEAN: Actual = { name: "boolean", source: "true", said: null, fact: true };

/** The two calls' actuals: of one kind, or of two, or one V30 makes an error. */
const PAIRS: readonly (readonly [Actual, Actual])[] = [
  [INTEGER, TEXT],
  [INTEGER, OTHER_INTEGER],
  [INTEGER, NUMBER],
  [TEXT, BOOLEAN],
];

/** How a call passes its actual. */
const PASSING: Readonly<Record<string, (actual: string) => string>> = {
  positional: (actual) => `f(${actual})`,
  named: (actual) => `f(p: ${actual})`,
  grouped: (actual) => `f(((${actual})))`,
};

const BODY = "function f(p): integer {\n  let local = p\n  say local + local\n  return 1\n}\n";

interface Entry {
  readonly source: (first: string, second: string) => string;
  /** The lines the caller says after both calls'; `null` where the calls stand outside the claim (the base's). */
  readonly after: readonly string[] | null;
  /** The inputs the caller requests of the player, in order (V30 §§20–21), which the play answers. */
  readonly inputs?: readonly string[];
}

/** Where the calls stand (V30 §17: operands and parts evaluate left to right). */
const ENTRIES: Readonly<Record<string, Entry>> = {
  statements: { source: (a, b) => `${a}\n${b}\n`, after: [] },
  // (a say, a button and an ask used as a value, whose operands the root's flow walk takes as its parts)
  "a say's value": {
    source: (a, b) => `let r = say ${a} + ${b}, instant\nsay "done"\n`,
    after: ["2", "done"],
  },
  "a button's label": {
    source: (a, b) => `let r = showButton "go \${${a} + ${b}}"\n`,
    after: [],
    // (`f` returns 1 for each call)
    inputs: ["button go 2"],
  },
  "an ask's prompt": {
    source: (a, b) => `let r = askText "q \${${a} + ${b}}"\n`,
    after: ["q 2"],
    inputs: ["text"],
  },
  list: { source: (a, b) => `let r = [${a}, ${b}]\nsay "done"\n`, after: ["done"] },
  "dict values": {
    source: (a, b) => `let r = dict{a: ${a}, b: ${b}}\nsay "done"\n`,
    after: ["done"],
  },
  "object fields": {
    source: (a, b) => `let r = {a: ${a}, b: ${b}}\nsay "done"\n`,
    after: ["done"],
  },
  operands: { source: (a, b) => `let r = ${a} + ${b}\nsay "done"\n`, after: ["done"] },
  interpolation: { source: (a, b) => `let r = "\${${a}}/\${${b}}"\nsay "done"\n`, after: ["done"] },
  "another call's arguments": {
    source: (a, b) =>
      `function take(a: integer, b: integer) {\n  say a + b\n}\ntake(${a}, b: ${b})\n`,
    after: ["2"],
  },
  branch: {
    source: (a, b) => `if true {\n  let r = ${a} + ${b}\n}\nsay "done"\n`,
    after: ["done"],
  },
  "another function's default": {
    source: (a, b) => `function g(n: integer = ${a} + ${b}) {\n  say n\n}\ng()\n`,
    after: null,
  },
  "a loop's head": { source: (a, b) => `repeat ${a} + ${b} {\n  say "body"\n}\n`, after: null },
};

const plan = (said: readonly string[] | null, inputs?: readonly string[]): Row["v30"] => ({
  outcome: "plan",
  warning: "none",
  reads: [],
  unknownLines: [],
  ...(said === null
    ? {}
    : {
        runs: [
          {
            said,
            failed: false,
            code: null,
            ...(inputs === undefined ? {} : { inputs }),
          } satisfies Run,
        ],
      }),
});

const row = (name: string, source: string, v30: Row["v30"], library?: string): Row => ({
  name,
  files: [
    { path: "main.tease", source: `${source}exit\n` },
    ...(library === undefined ? [] : [{ path: "library.tease", source: library }]),
  ],
  hosts: [null],
  v30,
});

export function regionRows(): readonly RegionRow[] {
  const rows: RegionRow[] = [];
  for (const [entryName, entry] of Object.entries(ENTRIES))
    for (const [passingName, pass] of Object.entries(PASSING))
      for (const [first, second] of PAIRS) {
        const name = `${entryName}, ${passingName}, ${first.name} then ${second.name}`;
        const source = `${BODY}${entry.source(pass(first.source), pass(second.source))}`;
        const errs = first.said === null || second.said === null;
        const said =
          errs || entry.after === null ? null : [first.said!, second.said!, ...entry.after];
        rows.push({
          row: row(name, source, errs ? { outcome: "errors" } : plan(said, entry.inputs)),
          answer: "p",
          axes: entryName,
        });
      }
  rows.push(
    ...slotRows(),
    ...wideningRows(),
    ...producerRows(),
    ...invocationRows(),
    ...screenRows(),
    ...independenceRows(),
    ...callRows(),
    ...receivingRows(),
  );
  return rows;
}

/** Written slots before and after the relevant one, a default and an explicit `null` (V30 §11). */
function slotRows(): RegionRow[] {
  const body = (signature: string, extra: string): string =>
    `function f(${signature}) {\n  let local = p\n  say local + local\n${extra}}\n`;
  return [
    {
      row: row(
        "a written slot before",
        `${body("w: integer, p", "  say w\n")}f(1, 3)\nf(2, "x")\n`,
        plan(["6", "1", "xx", "2"]),
      ),
      answer: "p",
      axes: "slots",
    },
    {
      row: row(
        "a written slot after",
        `${body("p, w: string", "  say w\n")}f(3, "a")\nf("x", w: "b")\n`,
        plan(["6", "a", "xx", "b"]),
      ),
      answer: "p",
      axes: "slots",
    },
    {
      // (the omitted call runs the default: one request with `p` omitted)
      row: row(
        "a literal default, omitted by one call",
        `${body('p = "d"', "")}f(3)\nf()\n`,
        plan(["6", "dd"]),
      ),
      answer: "p",
      axes: "slots",
    },
    {
      // (V30 §4: `null + null` is an error at that call; a supplied `null` is no omission, so the default does not run)
      row: row("an explicit null", `${body("p = 3", "")}f()\nf(p: null)\n`, { outcome: "errors" }),
      answer: "p",
      axes: "slots",
    },
  ];
}

/** A text-or-number formal beside a formal stored into a whole-number place. */
const COUNTED =
  "function f(p, count) {\n  let copy = p\n  say copy + copy\n  let whole: integer = count\n  say whole\n}\n";

/**
 * A function the screen or the caps keep from answers per call, planned over all calls: an assignment, an `otherwise`,
 * two defaults, a list, a computed default, read or not, more requests than its calls and default, a barred function
 * beside it.
 */
function screenRows(): RegionRow[] {
  const copied = (extra: string): string =>
    `function f(p) {\n  let local = p\n  say local + local\n${extra}}\n`;
  const rows: [string, string, readonly string[]][] = [
    [
      "an assignment",
      'function f(p) {\n  let local = p\n  local = p\n  say local + local\n}\nf(3)\nf("x")\n',
      ["6", "xx"],
    ],
    [
      "an `otherwise`",
      'function f(p) {\n  let local = p otherwise 1\n  say local + local\n}\nf(3)\nf("x")\n',
      ["6", "xx"],
    ],
    [
      "two defaults",
      'function f(p, q = 1, r = 2) {\n  let local = p\n  say local + local\n  say q + r\n}\nf(3)\nf("x")\n',
      ["6", "3", "xx", "3"],
    ],
    ["a list local", `${copied("  let both = [1, 2]\n")}f(3)\nf("x")\n`, ["6", "xx"]],
    [
      "a written list formal",
      'function f(p, w: list[integer]) {\n  let local = p\n  say local + local\n}\nf(3, [1])\nf("x", [2])\n',
      ["6", "xx"],
    ],
    [
      "a computed default",
      'function f(p, q = 1 + 1) {\n  let local = p\n  say local + local\n  say q\n}\nf(3)\nf("x")\n',
      ["6", "2", "xx", "2"],
    ],
    [
      "an unread computed default",
      'function f(p, q = 1 + 1) {\n  let local = p\n  say local + local\n}\nf(3)\nf("x")\n',
      ["6", "xx"],
    ],
    // (two calls, a default: two applications and two obligations past I + O <= C + D)
    [
      "requests past the caps",
      'function f(p, count = 1) {\n  let copy = p\n  say copy + copy\n  let whole: integer = count\n  say whole\n}\nf("a", 1)\nf(2, count: 2)\n',
      ["aa", "1", "4", "2"],
    ],
    [
      "beside a function the screen bars",
      `${copied("")}function g(p) {\n  let local = p\n  local = p\n  say local + local\n}\nf(3)\nf("x")\ng(3)\ng("x")\n`,
      ["6", "xx", "6", "xx"],
    ],
  ];
  return rows.map(([name, source, said]) => ({
    row: row(name, source, plan(said)),
    answer: "p",
    axes: "screen",
  }));
}

/**
 * A construct the screen admits beside a formal of two kinds: one none of whose places can depend on the call, of a
 * family or type the table does not name, in the function or a callee it copies; `logic` and `unary` reading a formal.
 */
function independenceRows(): RegionRow[] {
  const copied = (extra: string): string =>
    `function f(p) {\n  let local = p\n  say local + local\n${extra}}\n`;
  const rows: [string, string, readonly string[]][] = [
    [
      "a logical operator of no formal",
      `${copied("  say true and false\n")}f(3)\nf("x")\n`,
      ["6", "false", "xx", "false"],
    ],
    ["a duration of no formal", `${copied("  let pause = 2 s\n")}f(3)\nf("x")\n`, ["6", "xx"]],
    [
      "an empty list of no formal",
      `${copied("  let none: list[integer] = []\n")}f(3)\nf("x")\n`,
      ["6", "xx"],
    ],
    [
      "a built-in's call of no formal in a copied callee",
      `function three {\n  return toInteger("3")\n}\n${copied("  say three()\n")}f(3)\nf("x")\n`,
      ["6", "3", "xx", "3"],
    ],
    [
      "`not` of a formal",
      'function f(p, flag) {\n  let local = p\n  say local + local\n  say not flag\n}\nf(3, true)\nf("x", false)\n',
      ["6", "false", "xx", "true"],
    ],
    [
      "a unary minus of a formal",
      'function f(p, q) {\n  let local = p\n  say local + local\n  say -q\n}\nf(3, 2)\nf("x", 1.5)\n',
      ["6", "-2", "xx", "-1.5"],
    ],
  ];
  return rows.map(([name, source, said]) => ({
    row: row(name, source, plan(said)),
    answer: "p",
    axes: "independence",
  }));
}

/** The widening (V30 §12) by a contributor that runs, one that never does, and a default; a sibling stays apart. */
function wideningRows(): RegionRow[] {
  const body = "function f(p) {\n  let local = p\n  say local + local\n}\n";
  return [
    {
      row: row("a live non-whole call", `${body}f(3)\nf("x")\nf(0.5)\n`, plan(["6", "xx", "1"])),
      answer: "p",
      axes: "widening",
    },
    {
      row: row(
        "a non-whole call after exit",
        `${body}f(3)\nf("x")\nexit\nf(0.5)\n`,
        plan(["6", "xx"]),
      ),
      answer: "p",
      axes: "widening",
    },
    {
      // (every obligation omits the widened `p`: answered over all calls, ruling of #2768's addendum)
      row: row(
        "a non-whole default",
        'function f(p = 0.5) {\n  let local = p\n  say local + local\n}\nf(3)\nf("x")\n',
        plan(["6", "xx"]),
      ),
      answer: "p",
      axes: "widening",
    },
    {
      // (V30 §12: `count` is a number in every call, which a whole-number place refuses)
      row: row(
        "a non-whole call after exit, into a whole-number place",
        `${COUNTED}f("a", 1)\nf(2, count: 2)\nexit\nf(3, count: 0.5)\n`,
        { outcome: "errors" },
      ),
      answer: "p",
      axes: "widening",
    },
    {
      // (V30 §3: `2.0` is a number, whole or not)
      row: row(
        "an integral decimal after exit, into a whole-number place",
        `${COUNTED}f("a", 1)\nf(2, count: 2)\nexit\nf(3, count: 2.0)\n`,
        { outcome: "errors" },
      ),
      answer: "p",
      axes: "widening",
    },
    {
      row: row(
        "a sibling's non-whole call, beside a whole-number place",
        'function f(p, q, count) {\n  let copy = p\n  say copy + copy\n  say q\n  let whole: integer = count\n  say whole\n}\nf(3, 0.5, 1)\nf("x", 1, 2)\n',
        plan(["6", "0.5", "1", "xx", "1", "2"]),
      ),
      answer: "p",
      axes: "widening",
    },
    {
      row: row(
        "a sibling's non-whole call",
        'function f(p, q) {\n  let local = p\n  say local + local\n  say q\n}\nf(3, 0.5)\nf("x", 1)\n',
        plan(["6", "0.5", "xx", "1"]),
      ),
      answer: "p",
      axes: "widening",
    },
  ];
}

/**
 * Each actual a call may pass beside a call of another kind: a literal, or another expression whose source type its
 * answer at its occurrence agrees with (#2768, `source-type.ts`, ruling 52099), or outside data, answered over all
 * calls.
 */
function producerRows(): RegionRow[] {
  const body = "function f(p) {\n  let local = p\n  say local + local\n}\n";
  const cases: readonly [string, string, string | null, RegionRow["answer"]][] = [
    ["an integer", "3", "6", "p"],
    ["a number", "2.5", "5", "p"],
    ["a text", '"t"', "tt", "p"],
    ["a grouped integer", "((3))", "6", "p"],
    ["an interpolated text", '"t${1}"', "t1t1", "p"],
    ["a host value", "hostValue", null, "p"],
  ];
  return cases.map(([name, actual, said, answer]) => {
    // (beside a call of the other kind, so that the base cannot answer the pair as one kind)
    const text = actual.startsWith('"');
    const [other, otherSaid] = text ? ["3", "6"] : ['"x"', "xx"];
    return {
      row: row(
        `the actual ${name}`,
        `${body}f(${actual})\nf(${other})\n`,
        // (`hostValue` is null in the run: `null + null` is an error when the script runs, V30 §4)
        said === null ? plan(null) : plan([said, otherSaid]),
      ),
      answer,
      axes: "producers",
    };
  });
}

/**
 * An actual proved at its own occurrence (#2768, design report) by its type: at the root by the base's answer, inside a
 * function in each invocation of the caller that copies it, for the callee's several calls (V30 §11, §12, §13). A dead
 * call's actual that is no literal keeps the base's answer (ruling 50673 under #4491), over all calls.
 */
function invocationRows(): RegionRow[] {
  const pair = "function pair(a, b) {\n  return a + b\n}\n";
  const rows: readonly [string, string, readonly string[], RegionRow["answer"]][] = [
    [
      "a computed actual at the root",
      `${pair}let i = 2\nlet s: string = "x"\nsay pair(i + i, i)\nsay pair(s + s, s)\n`,
      ["6", "xxx"],
      "p",
    ],
    [
      "a negated formal and literal",
      `${pair}function outer(x) {\n  return pair(-x, x)\n}\nsay outer(2)\nsay pair(-2, -2)\nsay pair("x", "x")\n`,
      ["0", "-4", "xx"],
      "p",
    ],
    [
      "a formal its invocation's test leaves no kind",
      `${pair}function outer(x) {\n  if x is integer {\n    say pair(x, x)\n  }\n}\nsay pair("x", "y")\nouter(2)\nouter("x")\n`,
      ["xy", "4"],
      "p",
    ],
    [
      "an identity call's argument",
      `function id(z) {\n  return z\n}\n${pair}function outer(x) {\n  return pair(id(x), x)\n}\nsay pair(3, 3)\nsay outer(2)\nsay outer("x")\n`,
      ["6", "4", "xx"],
      "p",
    ],
    [
      "an identity call's argument at the root",
      `function id(z) {\n  return z\n}\n${pair}let i: integer = 2\nlet s: string = "x"\nsay pair(id(i), i)\nsay pair(s, s)\n`,
      ["4", "xx"],
      "p",
    ],
    [
      "a formal narrowed by a test",
      `${pair}function outer(x) {\n  if x is integer {\n    say pair(x, x)\n  }\n}\nlet n: number = 2\nsay pair("x", "y")\nouter(n)\nouter(1.5)\n`,
      ["xy", "4"],
      "p",
    ],
    [
      "formals relayed by name",
      'function pair(a, b) {\n  repeat b {\n    say a + a\n  }\n}\nfunction outer(x, y) {\n  pair(b: y, a: x)\n}\npair(1, 1)\nouter("x", 2)\n',
      ["2", "xx", "xx"],
      "p",
    ],
    [
      "an omitted formal beside a relayed one",
      'function f(a, b = 2) {\n  repeat b {\n    say a + a\n  }\n}\nfunction outer(y) {\n  f("x", y)\n}\nf(1)\nouter(3)\n',
      ["2", "2", "xx", "xx", "xx"],
      "p",
    ],
    [
      "a relay through a callee of one call",
      `${pair}function mid(y) {\n  return pair(y, y)\n}\nfunction outer(x) {\n  return mid(x)\n}\nsay pair(3, 3)\nsay outer(2)\nsay outer("x")\n`,
      ["6", "4", "xx"],
      "p",
    ],
    [
      "a shared callee's result in each invocation",
      `${pair}function outer(x) {\n  say pair(x, x) + x\n}\nsay pair(3, 3)\nouter(2)\nouter("x")\n`,
      ["6", "6", "xxx"],
      "p",
    ],
    [
      "a dead call's actual that is no literal",
      `${pair}let h: number = 2.5\nsay pair(1, 2)\nsay pair("x", "y")\nexit\nsay pair(h, 1)\n`,
      ["3", "xy"],
      "p",
    ],
  ];
  return [
    ...rows.map(([name, source, said, answer]) => ({
      row: row(name, source, plan(said)),
      answer,
      axes: "invocations",
    })),
    // (a read's type, not its value's kind: `repeat` takes no number, V30 §12)
    ...(
      [
        ["a variable written as a number", "let v: number = 2\n", ""],
        ["a variable a later store widens", "let v = 3\n", "v = 2.5\n"],
        ["a variable a store after exit widens", "let v = 3\n", "exit\nv = 2.5\n"],
      ] as const
    ).map(([name, before, after]) => ({
      row: row(
        name,
        `${before}function f(p) {\n  repeat p {\n    say "r"\n  }\n}\nf(2)\nf(v)\n${after}exit\n`,
        { outcome: "errors" },
      ),
      answer: "p" as const,
      axes: "invocations",
    })),
    // (the caps, I ≤ C, ruling 50673: `outer`'s three applications demand three vectors of `leaf`, of two source calls)
    {
      row: row(
        "a shared callee's demands past its source calls",
        `function leaf(x) {\n  let a = x\n  return a\n}\nfunction outer(x, p) {\n  say leaf(x)\n  say p + p\n}\nleaf(2)\nouter(2, 2)\nouter("x", "a")\nouter(true, "b")\nexit\n`,
        plan(["2", "4", "x", "aa", "true", "bb"]),
      ),
      answer: "p",
      axes: "invocations",
    },
    // (V30 §4: `true + true` is an error after `exit` too, and no request checks the dead call, #4395, ruling 52417)
    {
      row: row(
        "a shared callee whose dead call no relayed application checks",
        `${PAIR}function outer(x) {\n  return pair(x, x)\n}\nsay pair(3, 3)\nsay outer(2)\nsay outer("x")\nexit\nsay pair(true, true)\n`,
        { outcome: "errors" },
      ),
      answer: "p",
      axes: "invocations",
    },
    // (a source type takes no kind from a test, ruling 52099: `is number` leaves `v` and what it gives a number, which
    // `repeat` does not take, an error where only that number reaches `leaf`; a written integer stays one)
    ...(
      [
        ["a written number a positive test marks, as v", "number", "say leaf(v)", null, "e"],
        [
          "a written number a positive test marks, as v + 1",
          "number",
          "say leaf(v + 1)",
          null,
          "p",
        ],
        [
          "a copy of a written number a positive test marks",
          "number",
          "let w = v\n    say leaf(w)",
          null,
          "e",
        ],
        ["a local computed from it", "number", "let w = v + 1\n    say leaf(w)", null, "p"],
        [
          "a copy of a written integer a positive test marks",
          "integer",
          "let w = v\n    say leaf((w) + 1)",
          ["r", "r", "r", "r", "r", "3", "4", "r", "r", "r", "3", "xx"],
          "p",
        ],
      ] as const
    ).map(([name, type, arm, said, answer]) => ({
      row: row(
        name,
        `function leaf(x) {\n  let a = x\n  repeat a {\n    say "r"\n  }\n  return a\n}\nfunction outer(p) {\n  let v: ${type} = 2\n  if v is number {\n    ${arm}\n  }\n  say p + p\n}\nleaf(2)\nouter(2)\nouter("x")\nexit\n`,
        said === null ? { outcome: "errors" } : plan(said),
      ),
      answer,
      axes: "invocations",
    })),
    {
      // (a store of the tested number widens the local, though its contract keeps the test's integer)
      row: row(
        "a local a store of a tested written number widens",
        `function leaf(x) {\n  let a = x\n  repeat a {\n    say "r"\n  }\n  return a\n}\nfunction outer(p) {\n  let v: number = 2\n  let w = 2\n  if v is number {\n    w = v\n  }\n  say leaf(w)\n  say p + p\n}\nleaf(2)\nouter(2)\nouter("x")\nexit\n`,
        { outcome: "errors" },
      ),
      answer: "p",
      axes: "invocations",
    },
    {
      // (the text invocation's vector adds text and an integer, V30 §4: over all calls, the error #2720's)
      row: row(
        "an invocation whose vector errs",
        `${pair}function outer(x) {\n  return pair(x + x, 1)\n}\nsay pair(3, 3)\nsay outer(2)\nsay outer("x")\n`,
        { outcome: "errors" },
      ),
      answer: "p",
      axes: "invocations",
    },
  ];
}

/** A closure the request copies: its callees, the caller's body using them, what it says of an actual's line. */
interface Closure {
  readonly callees: string;
  readonly body: string;
  readonly said: (said: string) => readonly string[];
  /** A callee in a file of its own, as a global function (ADR 0022 rule 5). */
  readonly library?: string;
}

const TWICE = "function twice(q) {\n  return q + q\n}\n";

/** Each form of call a copied closure holds, its callees called once each. */
export const CLOSURES: Readonly<Record<string, Closure>> = {
  "a statement call": {
    callees: 'function note {\n  say "n"\n}\n',
    body: "  let local = p\n  say local + local\n  note()\n",
    said: (said) => [said, "n"],
  },
  "a callee's result": {
    callees: "function one {\n  return 1\n}\n",
    body: "  let n = one()\n  say n + 1\n  say p + p\n",
    said: (said) => ["2", said],
  },
  "a forwarded formal's result": {
    callees: TWICE,
    body: "  let local = twice(p)\n  say local\n",
    said: (said) => [said],
  },
  "a forwarded formal said": {
    callees: "function show(q) {\n  say q + q\n}\n",
    body: "  show(p)\n",
    said: (said) => [said],
  },
  "two levels": {
    callees: `${TWICE}function g(r) {\n  return twice(r)\n}\n`,
    body: "  say g(p)\n",
    said: (said) => [said],
  },
  "a callee's written local": {
    callees: "function keep(q) {\n  let n: integer = q\n  say n\n}\n",
    body: "  keep(1)\n  say p + p\n",
    said: (said) => ["1", said],
  },
  "two callees": {
    callees: `${TWICE}function note {\n  say "n"\n}\n`,
    body: "  note()\n  say twice(p)\n",
    said: (said) => ["n", said],
  },
  "another file": {
    callees: "",
    body: "  let local = twice(p)\n  say local\n",
    said: (said) => [said],
    library: `global ${TWICE}`,
  },
};

/**
 * Each closure form by each pair of actuals, planned where V30 plans and where V30 makes one call an error (#2720);
 * then forms the cut leaves out, planned over all calls.
 */
function callRows(): RegionRow[] {
  const rows: RegionRow[] = [];
  for (const [form, closure] of Object.entries(CLOSURES))
    for (const [first, second] of PAIRS) {
      const source = `${closure.callees}function f(p) {\n${closure.body}}\nf(${first.source})\nf(${second.source})\n`;
      const errs = first.said === null || second.said === null;
      rows.push({
        row: row(
          `${form}, ${first.name} then ${second.name}`,
          source,
          errs
            ? { outcome: "errors" }
            : plan([...closure.said(first.said!), ...closure.said(second.said!)]),
          closure.library,
        ),
        answer: "p",
        // (the mixed pair of each form always runs; the others in a full sweep, `visited`)
        axes:
          first === INTEGER && second === TEXT ? `calls: ${form}` : `calls: ${form}, other pairs`,
      });
    }
  const left: [string, string, readonly string[]][] = [
    // (every call of a callee reads its one result place, so two sites join)
    [
      "a callee called twice",
      `${TWICE}function f(p) {\n  say twice(p)\n  say twice("k")\n}\nf(3)\nf("x")\n`,
      ["6", "kk", "xx", "kk"],
    ],
    [
      "a call in a cycle",
      'function f(p, k) {\n  if k > 0 {\n    f(p, k - 1)\n  } else {\n    say p + p\n  }\n}\nf(3, 1)\nf("x", 0)\n',
      ["6", "xx"],
    ],
    [
      "a callee the screen bars",
      'function bump(q) {\n  let n = q\n  n = q\n  say n + n\n}\nfunction f(p) {\n  bump(p)\n}\nf(3)\nf("x")\n',
      ["6", "xx"],
    ],
  ];
  for (const [name, source, said] of left)
    rows.push({ row: row(name, source, plan(said)), answer: "p", axes: "calls: left out" });
  return rows;
}

const PAIR = "function pair(a, b) {\n  return a + b\n}\n";

/** A kind a receiving place takes: the call that fits it, what that call says, its written type, an operand of it. */
interface Received {
  readonly name: string;
  readonly call: string;
  readonly said: string;
  readonly type: string;
  readonly operand: { readonly source: string; readonly said: string };
  readonly test: string;
}

const RECEIVED: readonly Received[] = [
  {
    name: "integer",
    call: "pair(1, 2)",
    said: "3",
    type: "integer",
    operand: { source: " - 1", said: "2" },
    test: " > 2",
  },
  {
    name: "text",
    call: 'pair("a", "b")',
    said: "ab",
    type: "string",
    operand: { source: ' + "c"', said: "abc" },
    test: ' == "ab"',
  },
];

/**
 * Each root place that receives a callee's result (#2768, form 4), as source of a kind's fitting call `c` with what
 * it says, in order (V30 §§7, 11, 17, 23), `null` where V30 makes another kind's call an error there.
 */
const RECEIVING: Readonly<
  Record<
    string,
    (c: string, k: Received) => { readonly source: string; readonly said: readonly string[] }
  >
> = {
  "a written let": (c, k) => ({ source: `let n: ${k.type} = ${c}\nsay n\n`, said: [k.said] }),
  "an assignment": (c, k) => ({
    source: `let o: ${k.type} = ${k.call}\no = ${c}\nsay o\n`,
    said: [k.said],
  }),
  "a compound assignment": (c, k) => ({
    source: `let o: ${k.type} = ${k.call}\no += ${c}\nsay o\n`,
    said: [k.name === "integer" ? "6" : k.said + k.said],
  }),
  "a written argument": (c, k) => ({
    source: `function take(v: ${k.type}) {\n  say v\n}\ntake(${c})\n`,
    said: [k.said],
  }),
  "an operand": (c, k) => ({ source: `say ${c}${k.operand.source}\n`, said: [k.operand.said] }),
  "an unwritten argument": (c, k) => ({
    source: `function show(v) {\n  say v${k.operand.source}\n}\nshow(${c})\n`,
    said: [k.operand.said],
  }),
  "a condition": (c, k) => ({ source: `if ${c}${k.test} {\n  say "yes"\n}\n`, said: ["yes"] }),
  "a branch": (c, k) => ({
    source: `if 1 < 2 {\n  let n: ${k.type} = ${c}\n  say n\n}\n`,
    said: [k.said],
  }),
  "a loop's body": (c, k) => ({
    source: `repeat 2 {\n  let n: ${k.type} = ${c}\n  say n\n}\n`,
    said: [k.said, k.said],
  }),
};

/**
 * A root statement receiving a callee's result, at each place and kind, beside the callee's call of the other kind: a
 * plan where V30 plans, and where V30 makes the receiving call an error (its other kind there, #2720); then forms the
 * cut leaves out, planned over all calls.
 */
function receivingRows(): RegionRow[] {
  const rows: RegionRow[] = [];
  for (const [place, make] of Object.entries(RECEIVING))
    for (const [k, other] of [RECEIVED, [...RECEIVED].reverse()] as const) {
      const fits = make(k!.call, k!);
      rows.push({
        row: row(
          `receiving: ${place}, ${k!.name}`,
          `${PAIR}${fits.source}say ${other!.call}\n`,
          plan([...fits.said, other!.said]),
        ),
        answer: "p",
        axes: k === RECEIVED[0] ? `receiving: ${place}` : `receiving: ${place}, other kinds`,
      });
      // (a text call at an integer place's written type or operand: a compile error, V30 §§4, 17, which the call's
      // environment gives, #2768 step 3a; one direction a place, the branch's and the loop body's being the written
      // `let`'s)
      if (
        k === RECEIVED[0] &&
        !["a condition", "a compound assignment", "a branch", "a loop's body"].includes(place)
      )
        rows.push({
          row: row(
            `receiving: ${place}, ${other!.name} into ${k!.name}`,
            `${PAIR}${make(other!.call, k!).source}say ${k!.call}\n`,
            { outcome: "errors" },
          ),
          answer: "e",
          axes: `receiving: ${place}, other kinds`,
        });
    }
  const left: [string, string, readonly string[]][] = [
    // (the root's own values per call: an unwritten `let` holding the result, #2768)
    ["an unwritten let", `${PAIR}let n = pair(1, 2)\nsay n - 1\nsay pair("x", "y")\n`, ["2", "xy"]],
    // (ruling 47384: a shared callee no stub holds, its result possibly `null`, has no request; nor has one inside a
    // stub's own request)
    [
      "a shared callee no stub holds",
      `${PAIR}function pick(x) {\n  if x == x {\n    return x\n  }\n}\nif pair(1, 2) > 2 {\n  say pick(5)\n}\nsay pair("x", "y")\nsay pick("s")\n`,
      ["5", "xy", "s"],
    ],
    [
      "a shared callee inside a stub's own request",
      'function big(q) {\n  return q\n}\nfunction sh(p) {\n  let r = big(1)\n  say r\n  return p + p\n}\nlet n: integer = sh(2)\nsay n\nsay sh("x")\nsay big("s")\n',
      ["1", "4", "1", "xx", "s"],
    ],
    // (a loop's head, #2768's later parts: a shared callee's call there has no request, inside a receiving `if` too)
    [
      "a loop's head inside a branch",
      'function pair(v) {\n  return v + v\n}\nfunction keep(n: integer): boolean {\n  return n > 0\n}\nif pair(1) > 0 {\n  while keep(0) {\n    say "never"\n  }\n  say "done"\n}\nsay keep(2)\nsay pair("x")\n',
      ["done", "true", "xx"],
    ],
    // (the outermost receiver answers: an inner one whose outer `if` reads an unwritten `let` has no request)
    [
      "a receiver inside an `if` the screen bars",
      `${PAIR}let k = 1\nif k < 2 {\n  let n: integer = pair(1, 2)\n  say n\n}\nsay pair("x", "y")\n`,
      ["3", "xy"],
    ],
  ];
  for (const [name, source, said] of left)
    rows.push({
      row: row(`receiving: ${name}`, source, plan(said)),
      answer: "p",
      axes: "receiving: left out",
    });
  // (a callee with several source calls, held by its result in a function's request or a statement's)
  const shared: [string, string, readonly string[]][] = [
    [
      "a callee also called at the top",
      `${TWICE}function f(p) {\n  let c = twice(2)\n  say p + p\n  say c + 1\n}\nf(3)\nf("x")\nsay twice("s")\n`,
      ["6", "5", "xx", "5", "ss"],
    ],
    [
      "an identity callee also called at the top",
      'function wrap(v) {\n  return v\n}\nfunction f(p) {\n  let c = wrap(2)\n  say p + p\n  say c + 1\n}\nf(1)\nf("x")\nsay wrap("s")\n',
      ["2", "3", "xx", "3", "s"],
    ],
    [
      "an else-if ladder of shared callees",
      `${PAIR}${TWICE}if pair(1, 1) > 8 {\n  say "a"\n} else if twice(5) > 8 {\n  say "b"\n}\nsay pair("x", "y")\nsay twice("z")\n`,
      ["b", "xy", "zz"],
    ],
    // (V30 §§11, 17: two demanded vectors told apart by either formal, each proved for its own kind)
    [
      "two demanded vectors of two kinds",
      `${PAIR}let n: integer = pair(1, 2)\nsay n\nlet s: string = pair("x", "y")\nsay s\n`,
      ["3", "xy"],
    ],
    // (V30 §11: each call's own literals, the default never run; the demand cap, I ≤ C, which literal demands never pass)
    [
      "a shared callee with a default its calls supply",
      `function f(a, b = 2) {\n  say b\n  return a\n}\nlet n: integer = f(1, 2)\nsay n\nsay f("x", 3)\n`,
      ["2", "1", "3", "x"],
    ],
    // (V30 §32: a receiving statement in a `switch` arm; the subject stays refused, the `switch` screen's "this case")
    [
      "a receiver in a switch arm",
      `${PAIR}switch 3 {\n  case 3 {\n    let n: integer = pair(1, 2)\n    say n\n  }\n}\nsay pair("x", "y")\n`,
      ["3", "xy"],
    ],
    // (V30 §12: an operand inside an unwritten initializer; a later read of an unwritten `let` has no request, above)
    [
      "an operand in an unwritten initializer",
      `${PAIR}let n = pair(1, 2) - 1\nsay n\nsay pair("x", "y")\n`,
      ["2", "xy"],
    ],
    [
      "receivers nested in a receiver",
      `${PAIR}${TWICE}if pair(1, 2) > 2 {\n  let n: integer = twice(3)\n  say n\n}\nsay pair("x", "y")\nsay twice("z")\n`,
      ["6", "xy", "zz"],
    ],
  ];
  for (const [name, source, said] of shared)
    rows.push({
      row: row(`receiving: ${name}`, source, plan(said)),
      answer: "p",
      axes: "receiving: shared",
    });
  // (V30 makes a receiving call an error: a shared callee no stub may hold, or vectors no one formal tells apart)
  const unstubbed: [string, string, RegionRow["answer"]][] = [
    // (V30 §§13, 17: `pick` can end without a value, so its call may be `null` in a written integer)
    [
      "a shared callee whose result may be null",
      `function pick(a, b) {\n  if b {\n    return a\n  }\n}\nlet n: integer = pick(5, true)\nsay n\nsay pick("x", true)\n`,
      "e",
    ],
    // (V30 §12: the call after `exit` makes `a` a number in every call, so `pair(1, 2)` is a number)
    [
      "a shared callee widened after `exit`",
      `${PAIR}let n: integer = pair(1, 2)\nsay n\nsay pair("x", "y")\nexit\nsay pair(0.5, 1)\n`,
      "p",
    ],
    // (V30 §4: `1 + "y"` and `"x" + 2` add text and another value, in two calls; over all calls `a + b` warns and is
    // checked, the error #2720's)
    [
      "demanded vectors no one formal tells apart",
      `${PAIR}let n: integer = pair(1, 2)\nsay n\nlet s: string = pair(1, "y")\nsay s\nlet t: string = pair("x", 2)\nsay t\n`,
      "p",
    ],
  ];
  for (const [name, source, answer] of unstubbed)
    rows.push({
      row: row(`receiving: ${name}`, source, { outcome: "errors" }),
      answer,
      axes: "receiving: shared",
    });
  return rows;
}
