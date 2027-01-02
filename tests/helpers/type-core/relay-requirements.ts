// A body's requirement of a parameter carried through calls (#2686's second pull request): a read of a parameter
// without a written type outside its tests' guard regions passed whole to another such parameter (a relay). Each row has V30's answer stated from the
// language text, before any run (V30 §§4, 10–13, 17, 27, 29; ADR 0021 rules 1.2, 1.5, 1.8). The rows are the evidence
// of the change's plan (its sections 3 and 4), ported unchanged.

import type { Host, Row, Run, V30 } from "./direct-requirements.js";

type Scalar = boolean | number | string | null;

const main = (source: string): Row["files"] => [{ path: "main.tease", source }];
const kindOf = (v: Scalar): string =>
  typeof v === "boolean"
    ? "boolean"
    : typeof v === "number"
      ? Number.isInteger(v)
        ? "integer"
        : "number"
      : v === null
        ? "null"
        : "string";
const ERRORS: V30 = { outcome: "errors" };

// The relay family: owner × topology × the relay's binding (for `one`) × the relayer's default × the two first calls'
// actuals × the second first call live or after `exit`.

interface Owner {
  readonly use: string;
  readonly kinds: readonly string[];
  /** The runtime's failure code at the use. */
  readonly code: string;
  readonly result?: true;
  /** The text ending in the use's read of `q`. */
  readonly read: string;
  readonly fit: string;
  readonly bad: string;
  /** A fitting and a violating value of outside data. */
  readonly fitHost: Scalar;
  readonly badHost: Scalar;
}

// (#4389's owners, `direct-requirements.ts`, on `q`, and a written argument)
const OWNERS: Readonly<Record<string, Owner>> = {
  condition: {
    use: 'if q {\n    say "y"\n  }',
    kinds: ["boolean"],
    code: "TSR026",
    read: "if q",
    fit: "true",
    bad: "3",
    fitHost: true,
    badHost: 3,
  },
  count: {
    use: 'repeat q {\n    say "y"\n  }',
    kinds: ["integer"],
    code: "TSR043",
    read: "repeat q",
    fit: "2",
    bad: '"s"',
    fitHost: 2,
    badHost: "s",
  },
  subtract: {
    use: "say q - 1",
    kinds: ["integer", "number"],
    code: "TSR027",
    read: "say q",
    fit: "3",
    bad: '"s"',
    fitHost: 3,
    badHost: "s",
  },
  "written-local": {
    use: "let x: integer = q\n  say x",
    kinds: ["integer"],
    code: "TSR058",
    read: "= q",
    fit: "3",
    bad: '"s"',
    fitHost: 3,
    badHost: "s",
  },
  "written-result": {
    use: "return q",
    kinds: ["integer"],
    code: "TSR058",
    result: true,
    read: "return q",
    fit: "3",
    bad: '"s"',
    fitHost: 3,
    badHost: "s",
  },
  "written-argument": {
    use: "w(q)",
    kinds: ["integer"],
    code: "TSR058",
    read: "w(q",
    fit: "3",
    bad: '"s"',
    fitHost: 3,
    badHost: "s",
  },
};
const TOPOLOGIES = ["one", "two", "self", "swap", "fan-in", "direct-too"] as const;
export const DEFAULTS = ["none", "fit", "bad", "number"] as const;
export const ACTUALS = ["fit", "bad", "null", "number", "unknown", "omitted"] as const;
const LITERALS: Readonly<Record<string, Scalar>> = {
  true: true,
  "2": 2,
  "3": 3,
  '"s"': "s",
  null: null,
  "2.5": 2.5,
};

type Topology = (typeof TOPOLOGIES)[number];
/** A number's value; `NaN` for any other, which no row computes with. */
const num = (v: Scalar): number => (typeof v === "number" ? v : Number.NaN);
const literal = (text: string): Scalar => {
  const value = LITERALS[text];
  if (value === undefined) throw new Error(`No literal ${text}.`);
  return value;
};
type Actual = (typeof ACTUALS)[number];

/** One invocation's use of the value: the lines said after "in", and whether it fails (V30's runtime). */
function behave(name: string, owner: Owner, v: Scalar): { said: string[]; failed: boolean } {
  if (!owner.kinds.includes(kindOf(v))) return { said: [], failed: true };
  if (name === "condition") return { said: v === true ? ["y"] : [], failed: false };
  if (name === "count") return { said: Array.from({ length: num(v) }, () => "y"), failed: false };
  if (name === "subtract") return { said: [String(num(v) - 1)], failed: false };
  return { said: [String(v)], failed: false };
}

function relayRow(
  name: string,
  topology: Topology,
  binding: "positional" | "named",
  defaulted: (typeof DEFAULTS)[number],
  first: Actual,
  second: Actual,
  live: "live" | "dead",
): Row | null {
  const o = OWNERS[name]!;
  const cycle = topology === "self" || topology === "swap";
  if (cycle && (o.result === true || defaulted !== "none")) return null;
  if (defaulted === "none" && (first === "omitted" || second === "omitted")) return null;
  if ((topology === "direct-too" || topology === "fan-in") && second === "omitted") return null;
  const dtext = { none: null, fit: o.fit, bad: o.bad, number: "2.5" }[defaulted];
  const lit = (mode: Actual): string | null =>
    ({ fit: o.fit, bad: o.bad, null: "null", number: "2.5", unknown: "hostValue", omitted: null })[
      mode
    ];
  const p = dtext === null ? "p" : `p = ${dtext}`;
  const relay = binding === "named" ? "g(q: p)" : "g(p)";
  const say = o.result === true ? "say " : "";
  let source =
    (name === "written-argument" ? "function w(r: integer) {\n  say r\n}\n" : "") +
    (topology === "self"
      ? `function g(q, go) {\n  say "in"\n  ${o.use}\n  if go {\n    g(q, false)\n  }\n}\n`
      : topology === "swap"
        ? "function f(a, b, go) {\n  g(b, a, go)\n}\n" +
          `function g(q, d, go) {\n  say "in"\n  ${o.use}\n  if go {\n    f(q, d, false)\n  }\n}\n`
        : `function g(q)${o.result === true ? ": integer" : ""} {\n  say "in"\n  ${o.use}\n}\n`);
  // (each call of `g` that relays, by its line, with the first calls whose value it carries)
  const relays: [number, readonly number[]][] = [];
  const add = (text: string): number => {
    const line = source.split("\n").length;
    source += text;
    return line;
  };
  const lineOf = (text: string): number => source.split("\n").indexOf(text) + 1;
  if (topology === "one") {
    source += `function f(${p}) {\n`;
    relays.push([add(`  ${say}${relay}\n`), [0, 1]]);
    source += "}\n";
  } else if (topology === "two") {
    source += "function e(o) {\n";
    relays.push([add(`  ${say}g(o)\n`), [0, 1]]);
    source += `}\nfunction f(${p}) {\n  e(p)\n}\n`;
  } else if (topology === "fan-in") {
    source += `function f(${p}) {\n`;
    relays.push([add(`  ${say}g(p)\n`), [0]]);
    source += "}\nfunction f2(p) {\n";
    relays.push([add(`  ${say}g(p)\n`), [1]]);
    source += "}\n";
  } else if (topology === "direct-too") {
    source += `function f(${p}) {\n`;
    relays.push([add(`  ${say}g(p)\n`), [0]]);
    source += "}\n";
  } else relays.push([lineOf(topology === "self" ? "    g(q, false)" : "  g(b, a, go)"), [0, 1]]);
  const roots: number[] = [];
  for (const [i, mode] of [first, second].entries()) {
    if (i === 1 && live === "dead") source += "exit\n";
    const v = lit(mode);
    const call =
      topology === "self"
        ? `g(${v}, true)`
        : topology === "swap"
          ? `f(${v}, ${v}, true)`
          : topology === "fan-in"
            ? `${i === 0 ? "f" : "f2"}(${v ?? ""})`
            : topology === "direct-too" && i === 1
              ? `${say}g(${v})`
              : `f(${v ?? ""})`;
    roots.push(add(`${call}\n`));
  }
  if (live === "live") source += "exit\n";
  const rowName = [name, topology, binding, `default-${defaulted}`, first, second, live].join("/");

  // V30's answer: the values reaching the use are the first calls' and the relayer's default, which is checked once,
  // at the function, against what the body needs (V30 §11); a known value the use does not take, or a non-whole value
  // at a whole-number use (V30 §11, ADR 0021 rule 1.2), is an error
  const modes = [first, second];
  const reaching = modes.map((m) =>
    m === "unknown" ? null : literal(m === "omitted" ? dtext! : lit(m)!),
  );
  const known = reaching.filter((_, i) => modes[i] !== "unknown");
  if (dtext !== null) known.push(literal(dtext));
  const widened =
    o.kinds.includes("integer") &&
    !o.kinds.includes("number") &&
    known.some((v) => kindOf(v) === "number");
  if (widened || known.some((v) => !o.kinds.includes(kindOf(v))))
    return { name: rowName, files: main(source), hosts: [null], v30: ERRORS };
  const unknown = modes.flatMap((m, i) => (m === "unknown" ? [i] : []));
  const hosts: Scalar[] = unknown.length > 0 ? [o.fitHost, o.badHost, 2.5] : [null];
  const runs: Run[] = hosts.map((host) => {
    const said: string[] = [];
    let failed = false;
    for (const [i, mode] of modes.entries()) {
      if (i === 1 && live === "dead") break;
      const v = mode === "unknown" ? host : reaching[i]!;
      for (let k = 0; k < (cycle ? 2 : 1) && !failed; k++) {
        said.push("in");
        const out = behave(name, o, v);
        said.push(...out.said);
        failed = out.failed;
      }
      if (failed) break;
    }
    return { said, failed, code: failed ? o.code : null };
  });
  // (the calls of the use's own function that can hold an outside value: a relaying call carrying one, and a first
  // call of `g` itself, self's and direct-too's second)
  const lines = new Set(
    relays.filter(([, from]) => from.some((i) => unknown.includes(i))).map(([l]) => l),
  );
  if (topology === "self") for (const i of unknown) lines.add(roots[i]!);
  if (topology === "direct-too" && unknown.includes(1)) lines.add(roots[1]!);
  const read = source.indexOf(o.read) + o.read.length - 1;
  const liveUnknown = unknown.some((i) => i === 0 || live === "live");
  return {
    name: rowName,
    files: main(source),
    hosts,
    v30: {
      outcome: "plan",
      warning: liveUnknown ? "required" : unknown.length > 0 ? "optional" : "none",
      reads: [[read, read + 1]],
      unknownLines: [...lines].sort((a, b) => a - b),
      runs,
    },
  };
}

export function relayRows(): Row[] {
  const rows: Row[] = [];
  for (const name of Object.keys(OWNERS))
    for (const topology of TOPOLOGIES)
      for (const binding of topology === "one"
        ? (["positional", "named"] as const)
        : (["positional"] as const))
        for (const defaulted of DEFAULTS)
          for (const first of ACTUALS)
            for (const second of ACTUALS)
              for (const live of ["live", "dead"] as const) {
                const row = relayRow(name, topology, binding, defaulted, first, second, live);
                if (row !== null) rows.push(row);
              }
  return rows;
}

// The deciding rows: each a source the plan's table decides from the text (its section 3), then plan round 1's (its
// guard of a kind the use refuses, and the round's own cases).

const HOST: readonly Host[] = [3, "s", 2.5];
type Said = readonly [readonly string[], boolean, string | null];
const plays = (...runs: readonly Said[]): Run[] =>
  runs.map(([said, failed, code]) => ({ said, failed, code }));

/**
 * Where a plan's use warns: the text ending in its read (a name, or a name in parentheses, the whole argument as
 * written), the calls it names, and its file where not `main.tease`.
 */
interface Warned {
  readonly at: string;
  readonly lines: readonly (number | string)[];
  readonly file?: string;
  /** Only a call after `exit` holds an outside value. */
  readonly optional?: true;
}

function decided(
  name: string,
  v30: "errors" | readonly Said[],
  files: string | Row["files"],
  hosts: readonly Host[] = [null],
  warned?: Warned,
): Row {
  const list = typeof files === "string" ? main(files) : files;
  if (v30 === "errors") return { name, files: list, hosts, v30: ERRORS };
  const runs = plays(...v30);
  if (warned === undefined)
    return {
      name,
      files: list,
      hosts,
      v30: { outcome: "plan", warning: "none", reads: [], unknownLines: [], runs },
    };
  const source = list.find((f) => f.path === (warned.file ?? "main.tease"))!.source;
  const end = source.indexOf(warned.at) + warned.at.length;
  const read = /(\w+|\(\w+\))$/.exec(warned.at)![0];
  return {
    name,
    files: list,
    hosts,
    v30: {
      outcome: "plan",
      warning: warned.optional === true ? "optional" : "required",
      reads: [[end - read.length, end]],
      ...(warned.file === undefined ? {} : { file: warned.file }),
      unknownLines: warned.lines,
      runs,
    },
  };
}

const G = "function g(q) {\n  say q - 1\n}\n";
const F = "function f(p) {\n  g(p)\n}\n";
const H3 =
  "function h(r) {\n  say r - 1\n}\nfunction g(q) {\n  h(q)\n}\nfunction f(p) {\n  g(p)\n}\n";
const SELF = "function f(p, go) {\n  say p - 1\n  if go {\n    f(p, false)\n  }\n}\n";
const SWAP =
  "function f(a, b, go) {\n  g(b, a, go)\n}\nfunction g(c, d, go) {\n  say c - 1\n  if go {\n    f(c, d, false)\n  }\n}\n";
const KEEP =
  "function f(a, b, go) {\n  g(b, a, go)\n}\nfunction g(c, d, go) {\n  say c - 1\n  if go {\n    f(d, c, false)\n  }\n}\n";
const W = "function g(q: integer) {\n  say q\n}\n";
const COUNT = 'function g(q) {\n  repeat q {\n    say "r"\n  }\n}\n';
const RING = (b: string) =>
  "function f1(a, b, go) {\n  say a - 1\n  if go {\n    f2(a, b)\n  }\n}\nfunction f2(a, b) {\n  f3(b, a)\n}\n" +
  `function f3(a, b) {\n  f1(a, b, false)\n}\nf1(3, ${b}, true)\nexit\n`;
const SINK = (use: string, result = "") =>
  `function sink(q)${result} {\n  if q is string {\n    say "inside"\n${use}\n  }\n${result === "" ? "" : "  return 0\n"}}\n`;
const ROUTED = "function route(p) {\n  sink(p)\n}\nroute(hostValue)\nexit\n";
const CYCLE = (first: string) =>
  `function entry(go, first = ${first}, second = 4) {\n  tail(again: go, right: first, left: second)\n}\n` +
  "function tail(again, left, right) {\n  say left - 1\n  if again {\n    entry(false, second: right, first: left)\n  }\n}\n" +
  "entry(true, first: hostValue)\nexit\n";

const SINK_Q = "function sink(q) {\n  say q - 1\n}\n";
const GUARDED_RUNS: readonly Said[] = [
  [["2", "2"], false, null],
  [[], true, "TSR027"],
  [["1.5"], false, null],
];
const NARROWED = "if p is integer {\n    sink(p)\n  }";
/** A guard narrowing `p` at its relayed read, by its form, and the first calls (`route` and a direct `sink`). */
const GUARDS: readonly [string, string, string][] = [
  ["if", `  ${NARROWED}`, "route(hostValue)\nsink(hostValue)\n"],
  [
    "switch",
    "  switch p {\n    case is integer {\n      sink(p)\n    }\n  }",
    "route(hostValue)\nsink(hostValue)\n",
  ],
  ["and", "  if p is integer and true {\n    sink(p)\n  }", "route(hostValue)\nsink(hostValue)\n"],
  [
    "nested",
    `  if true {\n    ${NARROWED.replaceAll("\n", "\n  ")}\n  }`,
    "route(hostValue)\nsink(hostValue)\n",
  ],
  ["through-a-variable", `  ${NARROWED}`, "let v = hostValue\nroute(v)\nsink(v)\n"],
];

export function decidingRows(): Row[] {
  return [
    // V30 §11: each call types q from p's own argument
    decided("relay-fit", [[["2", "3"], false, null]], G + F + "f(3)\nf(4)\nexit\n"),
    // V30 §11: f("x") gives q text, which q - 1 refuses (#4367's error)
    decided("relay-bad", "errors", G + F + 'f(3)\nf("x")\nexit\n'),
    // V30 §11: an outside argument is checked at q - 1 when it runs
    decided(
      "relay-unknown",
      [
        [["2", "2"], false, null],
        [["2"], true, "TSR027"],
        [["2", "1.5"], false, null],
      ],
      G + F + "f(3)\nf(hostValue)\nexit\n",
      HOST,
      { at: "say q", lines: [5] },
    ),
    // V30 §11: the outside call does not hide f("x")
    decided("relay-unknown-and-bad", "errors", G + F + 'f(hostValue)\nf("x")\nexit\n', HOST),
    decided("relay-direct-too", [[["4", "2"], false, null]], G + F + "g(5)\nf(3)\nexit\n"),
    // V30 §11: g("x") itself
    decided("relay-direct-bad", "errors", G + F + 'g("x")\nf(3)\nexit\n'),
    // V30 §11 through two relays
    decided("relay-three", [[["2"], false, null]], H3 + "f(3)\nexit\n"),
    decided("relay-three-bad", "errors", H3 + 'f(3)\nf("x")\nexit\n'),
    decided(
      "relay-three-unknown",
      [
        [["2"], false, null],
        [[], true, "TSR027"],
        [["1.5"], false, null],
      ],
      H3 + "f(hostValue)\nexit\n",
      HOST,
      { at: "say r", lines: [5] },
    ),
    // V30 §§10–11: a named argument binds q
    decided(
      "relay-named",
      [[["2"], false, null]],
      G + "function f(p) {\n  g(q: p)\n}\nf(3)\nexit\n",
    ),
    decided(
      "relay-named-reversed",
      [[["2"], false, null]],
      "function g(a, b) {\n  say b - a\n}\nfunction f(p) {\n  g(b: p, a: 1)\n}\nf(3)\nexit\n",
    ),
    decided(
      "relay-parenthesized",
      [[["2"], false, null]],
      G + "function f(p) {\n  g((p))\n}\nf(3)\nexit\n",
    ),
    decided(
      "relay-receiver-default",
      [[["0", "2"], false, null]],
      "function g(q = 1) {\n  say q - 1\n}\n" + F + "g()\nf(3)\nexit\n",
    ),
    decided(
      "relay-sender-default",
      [[["1", "2"], false, null]],
      G + "function f(p = 2) {\n  g(p)\n}\nf()\nf(3)\nexit\n",
    ),
    // V30 §11: the default is checked once, at the function, against what the body needs, through g
    decided(
      "relay-sender-default-bad",
      "errors",
      G + 'function f(p = "x") {\n  g(p)\n}\nf(3)\nexit\n',
    ),
    decided(
      "relay-sender-default-null",
      "errors",
      G + "function f(p = null) {\n  g(p)\n}\nf(3)\nexit\n",
    ),
    // V30 §11: a null argument types p as null
    decided("relay-explicit-null", "errors", G + F + "f(null)\nexit\n"),
    // V30 §11: the recursive call passes the same value
    decided("relay-self", [[["2", "2"], false, null]], SELF + "f(3, true)\nexit\n"),
    decided("relay-self-bad", "errors", SELF + 'f(3, true)\nf("x", false)\nexit\n'),
    // (the use's calls in source order: the recursive call, then the first call)
    decided(
      "relay-self-unknown",
      [
        [["2", "2"], false, null],
        [[], true, "TSR027"],
        [["1.5", "1.5"], false, null],
      ],
      SELF + "f(hostValue, true)\nexit\n",
      HOST,
      { at: "say p", lines: [4, 7] },
    ),
    // V30 §11: c takes b's 3 and, through f(c, d) and a, d's 0: both integers
    decided("relay-swap-fit", [[["2", "-1"], false, null]], SWAP + "f(0, 3, true)\nexit\n"),
    // V30 §11: f(c, d) makes b = d = "x", so g's c takes "x", which c - 1 refuses
    decided("relay-swap-bad", "errors", SWAP + 'f("x", 3, true)\nexit\n'),
    // V30 §11: f(d, c) gives a = d, b = c, so g's c takes b's values only: a's "x" stays in a and d, which no use needs
    decided("relay-keep-other-bad", [[["2", "2"], false, null]], KEEP + 'f("x", 3, true)\nexit\n'),
    // V30 §27: the timer reads p after f returns; the session ends before it is due
    decided(
      "relay-captured",
      [[[], false, null]],
      G + "function f(p) {\n  timer async 1 s {\n    g(p)\n  }\n}\nf(3)\nexit\n",
    ),
    // V30 §§11–12: a local copy relayed
    decided(
      "relay-copy",
      [[["2"], false, null]],
      G + "function f(p) {\n  let x = p\n  g(x)\n}\nf(3)\nexit\n",
    ),
    // V30 §11: a written parameter's argument check
    decided("relay-written", [[["3"], false, null]], W + F + "f(3)\nexit\n"),
    decided("relay-written-bad", "errors", W + F + 'f("x")\nexit\n'),
    // V30 §11: checked at the argument g(p) when it runs
    decided(
      "relay-written-unknown",
      [
        [["3"], false, null],
        [[], true, "TSR058"],
        [[], true, "TSR058"],
      ],
      W + F + "f(hostValue)\nexit\n",
      HOST,
      { at: "g(p", lines: [7] },
    ),
    // V30 §11: an integer fits number
    decided(
      "relay-written-number",
      [[["3"], false, null]],
      "function g(q: number) {\n  say q\n}\n" + F + "f(3)\nexit\n",
    ),
    // V30 §11: 2.5 does not fit q: integer
    decided("relay-written-widen", "errors", W + F + "f(3)\nf(2.5)\nexit\n"),
    decided(
      "relay-access",
      [[["3"], false, null]],
      "function g(q) {\n  say q.length\n}\n" + F + 'f("abc")\nexit\n',
    ),
    // V30 §11: g's use takes any value
    decided(
      "relay-any",
      [[["3", "x"], false, null]],
      "function g(q) {\n  say q\n}\n" + F + 'f(3)\nf("x")\nexit\n',
    ),
    decided(
      "relay-fan-in",
      [[["2", "4", "9"], false, null]],
      G + "function f1(p) {\n  g(p)\n}\nfunction f2(p) {\n  g(p)\n}\nf1(3)\nf2(5)\ng(10)\nexit\n",
    ),
    decided(
      "relay-fan-in-bad",
      "errors",
      G + 'function f1(p) {\n  g(p)\n}\nfunction f2(p) {\n  g(p)\n}\nf1(3)\nf2("x")\nexit\n',
    ),
    decided("relay-count", [[["r", "r", "r"], false, null]], COUNT + F + "f(3)\nexit\n"),
    // V30 §11: checked at the repeat
    decided(
      "relay-count-unknown",
      [
        [["r", "r", "r"], false, null],
        [[], true, "TSR043"],
        [[], true, "TSR043"],
      ],
      COUNT + F + "f(hostValue)\nexit\n",
      HOST,
      { at: "repeat q", lines: [7] },
    ),
    decided(
      "relay-condition",
      [[["y"], false, null]],
      'function g(q) {\n  if q {\n    say "y"\n  }\n}\n' + F + "f(true)\nexit\n",
    ),
    // V30 §§4, 11: each call's own pair (#2768's)
    decided(
      "relay-plus-pair",
      [[["3", "xy"], false, null]],
      'function g(a, b) {\n  say a + b\n}\nfunction f(x, y) {\n  g(x, y)\n}\nf(1, 2)\nf("x", "y")\nexit\n',
    ),
    decided(
      "relay-same-twice",
      [[["0"], false, null]],
      "function g(a, b) {\n  say a - b\n}\nfunction f(p) {\n  g(p, p)\n}\nf(3)\nexit\n",
    ),
    decided(
      "relay-and-use",
      [[["2", "2"], false, null]],
      G + "function f(p) {\n  say p - 1\n  g(p)\n}\nf(3)\nexit\n",
    ),
    // V30 §11: p must take both q - 1 and a condition
    decided(
      "relay-and-use-clash",
      "errors",
      'function g(q) {\n  if q {\n    say "y"\n  }\n}\nfunction f(p) {\n  say p - 1\n  g(p)\n}\nf(3)\nexit\n',
    ),
    // ADR 0021 rule 1.8: type checks apply to all code
    decided("relay-after-exit", "errors", G + F + 'f(3)\nexit\nf("x")\n'),
    decided("relay-dead-function", "errors", G + F + 'f(3)\nfunction never {\n  f("x")\n}\nexit\n'),
    // V30 §11: an uncalled relayer passes nothing
    decided("relay-uncalled-relayer", [[["2"], false, null]], G + F + "g(3)\nexit\n"),
    // V30 §11: q - 1 takes a number
    decided("relay-widen", [[["2", "1.5"], false, null]], G + F + "f(3)\nf(2.5)\nexit\n"),
    // V30 §11 (shake(0.5)): a non-whole argument makes q a number in every call
    decided("relay-widen-count", "errors", COUNT + F + "f(3)\nf(2.5)\nexit\n"),
    // V30 §§11–12: the non-whole argument widens wherever it is
    decided("relay-widen-dead", "errors", COUNT + F + "f(3)\nexit\nf(2.5)\n"),
    decided(
      "relay-written-local",
      [[["3"], false, null]],
      "function g(q) {\n  let n: integer = q\n  say n\n}\n" + F + "f(3)\nexit\n",
    ),
    // V30 §12: checked at the store
    decided(
      "relay-written-local-unknown",
      [
        [["3"], false, null],
        [[], true, "TSR058"],
        [[], true, "TSR058"],
      ],
      "function g(q) {\n  let n: integer = q\n  say n\n}\n" + F + "f(hostValue)\nexit\n",
      HOST,
      { at: "= q", lines: [6] },
    ),
    decided(
      "relay-written-return",
      [[["3"], false, null]],
      "function g(q): integer {\n  return q\n}\nfunction f(p) {\n  say g(p)\n}\nf(3)\nexit\n",
    ),
    // V30 §13: the text call never reaches g (a use only some invocations reach: #2768)
    decided(
      "relay-guarded",
      [[["2"], false, null]],
      G + 'function f(p) {\n  if p is integer {\n    g(p)\n  }\n}\nf(3)\nf("x")\nexit\n',
    ),
    // V30 §12: q is assigned in g (#2768's)
    decided(
      "relay-receiver-stores",
      [[["0"], false, null]],
      "function g(q) {\n  q = 1\n  say q - 1\n}\n" + F + "f(3)\nexit\n",
    ),
    // V30 §12: p is assigned before the relay (#2768's)
    decided(
      "relay-sender-stores",
      [[["1"], false, null]],
      G + "function f(p) {\n  p = 2\n  g(p)\n}\nf(3)\nexit\n",
    ),
    // V30 §17: the result follows the call (#2768's)
    decided(
      "relay-result-used",
      [[["2"], false, null]],
      "function g(q) {\n  return q\n}\nfunction f(p) {\n  say g(p) - 1\n}\nf(3)\nexit\n",
    ),
    // V30 §11: a computed argument (#2768's)
    decided(
      "relay-computed",
      [[["3"], false, null]],
      G + "function f(p) {\n  g(p + 1)\n}\nf(3)\nexit\n",
    ),
    // V30 §11: f1(a, b) relays to f2(a, b), f2 to f3(b, a), f3 back to f1(a, b): a in f1 takes both 3 and "x"
    decided("relay-ring-swap", "errors", RING('"x"')),
    // V30 §11: a in f1 takes 3 and 4
    decided("relay-ring-swap-fit", [[["2", "3"], false, null]], RING("4")),
    // V30 §11, ADR 0021 rule 1.8: the outside call after exit keeps the check, never run
    decided(
      "relay-unknown-dead",
      [[["2"], false, null]],
      G + F + "f(3)\nexit\nf(hostValue)\n",
      ["s"],
      { at: "say q", lines: [], optional: true },
    ),
    // V30 §11: the default "x" is checked once against q - 1, through g
    decided(
      "relay-sender-default-bad-unknown",
      "errors",
      G + 'function f(p = "x") {\n  g(p)\n}\nf(hostValue)\nexit\n',
      HOST,
    ),
    // V30 §11: no call omits p, so its outside default never runs; q - 1 takes 3
    decided(
      "relay-sender-default-unknown",
      [[["2"], false, null]],
      G + "function f(p = hostValue) {\n  g(p)\n}\nf(3)\nexit\n",
      ["s"],
    ),
    // V30 §§11, 16: ["x"][0] is text, which q - 1 refuses
    decided("relay-unjudged-producer", "errors", G + F + 'f(["x"][0])\nexit\n'),
    // V30 §11: c takes b's outside value only; a's "x" stays in a and d
    decided(
      "relay-keep-other-unknown",
      [
        [["2", "2"], false, null],
        [[], true, "TSR027"],
        [["1.5", "1.5"], false, null],
      ],
      KEEP + 'f("x", hostValue, true)\nexit\n',
      HOST,
      { at: "say c", lines: [2] },
    ),
    // V30 §11: checked at the first q - 1; x is a number
    decided(
      "relay-open-downstream",
      [
        [["2", "4"], false, null],
        [[], true, "TSR027"],
        [["1.5", "3"], false, null],
      ],
      "function g(q) {\n  say q - 1\n  let x = q - 1\n  say x * 2\n}\n" +
        F +
        "f(hostValue)\nexit\n",
      HOST,
    ),
    // V30 §§11, 17: checked at q - 1; the returned q is discarded
    decided(
      "relay-result-downstream",
      [
        [["2", "2"], false, null],
        [["2"], true, "TSR027"],
        [["2", "1.5"], false, null],
      ],
      "function g(q) {\n  say q - 1\n  return q\n}\n" + F + "f(3)\nf(hostValue)\nexit\n",
      HOST,
    ),
    // V30 §§11, 29: a global function relays across files
    decided(
      "relay-cross-file",
      [
        [["2"], false, null],
        [[], true, "TSR027"],
        [["1.5"], false, null],
      ],
      [
        { path: "main.tease", source: "global function f(p) {\n  g(p)\n}\nf(hostValue)\nexit\n" },
        { path: "b.tease", source: "global function g(q) {\n  say q - 1\n}\n" },
      ],
      HOST,
      { at: "say q", lines: ["line 2 of main.tease"], file: "b.tease" },
    ),
    // plan round 1: a guard proves text at the use, which V30 makes an error (V30 §§4, 5, 11–13, 17), behind a relay
    // and, the control, with a direct outside call
    decided(
      "guard-proves-text-at-written-argument",
      "errors",
      "function need(n: integer) {\n  say n\n}\n" + SINK("    need(q)") + ROUTED,
    ),
    decided(
      "guard-proves-text-at-written-store",
      "errors",
      SINK("    let n: integer = q\n    say n") + ROUTED,
    ),
    decided(
      "guard-proves-text-at-written-result",
      "errors",
      SINK("    return q", ": integer") + ROUTED,
    ),
    decided("guard-proves-text-at-operator", "errors", SINK("    say q - 1") + ROUTED),
    decided(
      "guard-proves-text-at-count",
      "errors",
      SINK('    repeat q {\n      say "round"\n    }') + ROUTED,
    ),
    decided(
      "guard-proves-text-at-condition",
      "errors",
      SINK('    if q {\n      say "yes"\n    }') + ROUTED,
    ),
    decided(
      "guard-proves-text-direct-control",
      "errors",
      SINK("    say q - 1") + "sink(hostValue)\nexit\n",
    ),
    // plan round 1's own cases: V30 §11, a read passed to two callees keeps both requirements
    decided(
      "fan-out-open-callee",
      [
        [["open", "3", "abc", "open", "2", "ok"], false, null],
        [["open", "3", "abc", "open"], true, "TSR017"],
      ],
      'function closed(q: string) {\n  say q\n}\nfunction open(q) {\n  say "open"\n  say q.length\n}\n' +
        'function route(p) {\n  open(p)\n  closed(p)\n}\nroute("abc")\nroute(hostValue)\nexit\n',
      ["ok", 3],
    ),
    // V30 §§11–13: the type test admits only integers to sink, so known text and outside text reach no fixed use
    decided(
      "guarded-relay-with-known-mixed-calls",
      [
        [["done", "2", "done"], false, null],
        [["done", "done"], false, null],
        [["done", "done"], false, null],
      ],
      "function sink(q) {\n  say q - 1\n}\nfunction route(p) {\n  if p is integer {\n    sink(q: (p))\n  }\n" +
        '  say "done"\n}\nroute("s")\nroute(hostValue)\nexit\n',
      HOST,
    ),
    // V30 §§10–11: the omitted second slot starts at 4, then the back edge gives it the first slot's outside value
    decided(
      "named-cycle-omitted-slot",
      [
        [["3", "2"], false, null],
        [["3"], true, "TSR027"],
        [["3", "1.5"], false, null],
      ],
      CYCLE("2"),
      HOST,
      { at: "say left", lines: [2] },
    ),
    // V30 §11: every call gives first, but its text default must still meet the requirement that reaches it
    decided("named-cycle-bad-unused-default", "errors", CYCLE('"s"'), [3]),
    // V30 §§10–12: the written integer parameter checks the parenthesized value before the callee runs; the warning
    // stands at the whole argument as written (#4016)
    decided(
      "named-argument-parenthesized-two-relays",
      [
        [["inner", "3"], false, null],
        [["inner"], true, "TSR058"],
        [["inner"], true, "TSR058"],
      ],
      'function need(n: integer) {\n  say n\n}\nfunction inner(q) {\n  say "inner"\n  need(n: (q))\n}\n' +
        "function outer(p) {\n  inner((p))\n}\nouter(hostValue)\nexit\n",
      HOST,
      { at: "need(n: (q)", lines: [9] },
    ),
    // V30 §§10–11: global relays bind one formal by name and by position; the omitted default and the direct call fit
    decided(
      "cross-file-named-fan-in",
      [
        [["3", "2", "6"], false, null],
        [["3"], true, "TSR027"],
        [["3", "1.5", "6"], false, null],
      ],
      [
        { path: "main.tease", source: "relayA()\nrelayB(hostValue)\nsink(7)\nexit\n" },
        { path: "a.tease", source: "global function relayA(p = 4) {\n  sink(q: p)\n}\n" },
        { path: "b.tease", source: "global function relayB(p) {\n  sink(p)\n}\n" },
        { path: "s.tease", source: "global function sink(q) {\n  say q - 1\n}\n" },
      ],
      HOST,
      { at: "say q", lines: ["line 2 of b.tease"], file: "s.tease" },
    ),
    // V30 §11: each argument goes to its own parameter; the written one checks the second call's outside value
    decided(
      "relay-and-written-siblings",
      [
        [["2", "4", "4", "3"], false, null],
        [["2", "4", "4"], true, "TSR058"],
        [["2", "4", "4"], true, "TSR058"],
      ],
      "function emit(q) {\n  say q - 1\n}\nfunction need(n: integer) {\n  say n\n}\n" +
        "function route(p, q) {\n  emit(p)\n  need(n: q)\n}\nroute(3, 4)\nroute(5, hostValue)\nexit\n",
      HOST,
      { at: "need(n: q", lines: [12] },
    ),
    // the final review's: a read a test narrows is no relay, so the use keeps its refusal by name (#2768), where V30
    // plans and its warning names the direct call only (V30 §§11, 13)
    ...GUARDS.map(([name, guarded, calls]) => {
      const source = `${SINK_Q}function route(p) {\n${guarded}\n}\n${calls}exit\n`;
      const direct = source.split("\n").findIndex((line) => line.startsWith("sink(")) + 1;
      return decided(`guarded-relay-${name}`, GUARDED_RUNS, source, HOST, {
        at: "say q",
        lines: [direct],
      });
    }),
    // V30 §§11, 13: a test of another value narrows no relayed read: both calls are named
    decided(
      "guarded-other-value",
      [
        [["2", "2"], false, null],
        [[], true, "TSR027"],
        [["1.5", "1.5"], false, null],
      ],
      `${SINK_Q}function route(p, v) {\n  if v is integer {\n    sink(p)\n  }\n}\nroute(hostValue, 1)\nsink(hostValue)\nexit\n`,
      HOST,
      { at: "say q", lines: [6, 10] },
    ),
    // V30 §11: a written list argument is no written type of one kind, so it keeps its refusal by name
    decided(
      "relay-written-list",
      [[[], true, null]],
      'function sink(q: list[integer]) {\n  say "list"\n}\nfunction route(p) {\n  sink(p)\n}\nroute(hostValue)\nexit\n',
      [3],
    ),
    // V30 §11: the use's calls in source order, their origins the other way round (the first, line 10's, is
    // the warning's provenance: alike in text for every outside value, so its trace stands in the plan's evidence)
    decided(
      "relay-inverted-origins",
      [
        [["2", "2"], false, null],
        [[], true, "TSR027"],
        [["1.5", "1.5"], false, null],
      ],
      `${SINK_Q}function first(p) {\n  sink(p)\n}\nfunction second(p) {\n  sink(p)\n}\nsecond(hostValue)\nfirst(hostValue)\nexit\n`,
      HOST,
      { at: "say q", lines: [5, 8] },
    ),
  ];
}
