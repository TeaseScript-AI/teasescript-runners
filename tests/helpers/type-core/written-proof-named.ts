// #4210's named rows (`WRITTEN_PROOF_NAMED`): the issue's witnesses (I), its plan's deciding cases (A–G, T), the
// lost-diagnostic rows of #4238 (L), the later `null` store of #4242 (N) and the work limit's row (W). Each expected
// answer is V30's, stated from the text.

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  checkAt,
  lineOf,
  said,
  type Answer,
  type Check,
  type Diagnostic,
  type Fixture,
  type WrittenProofRow,
} from "./written-proof-family.js";

const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const dict = (
  entries: Readonly<Record<string, SerializableRuntimeValue>>,
): SerializableRuntimeValue => ({
  kind: "dict",
  entries: Object.entries(entries).map(([key, value]) => ({ key, value })),
});
const A1 = dict({ a: 1 });
const OBJECT_1: SerializableRuntimeValue = {
  kind: "object",
  properties: [{ name: "a", value: 1 }],
};
const AX = dict({ a: "x" });

const fn = (parameter = "n: integer", result = "", expression = "n + 1", name = "f"): string =>
  `function ${name}(${parameter})${result} { return ${expression} }\n`;
const indent = (body: string, by: string): string => body.replaceAll("\n", `\n${by}`);
const copy = (body: string, type = "dict[string, integer]", read = 'd["a"]'): string =>
  `let d = input\nif d is ${type} {\n  let v = ${read}\n  ${indent(body, "  ")}\n}\nexit\n`;
const loop = (body: string, names = "v", type = "list[integer]"): string =>
  `let xs = input\nif xs is ${type} {\n  for ${names} in xs {\n    ${indent(body, "    ")}\n  }\n}\nexit\n`;
const numbers = (
  body: string,
  type = "dict[string, number]",
  f = fn("n: number", "", "n + 0.5"),
): string => f + copy(`v = f(f(v))\n${body}`, type);

/** A run: `input`, what it says, the line it fails at, and `gate` where the source reads it. */
type Run = readonly [
  input: SerializableRuntimeValue,
  says: readonly string[],
  failsAt?: string | undefined,
  gate?: boolean,
];
/** A check by its line's text, type and place (`typeCheck`). */
type Spec = readonly [line: string, type: string, place: string];
/** A diagnostic by its code and line's text: a warning, or `error`. */
type Said = readonly [code: string, line: string, severity?: "error"];
interface Named {
  readonly source: string;
  readonly globals?: readonly string[];
  /** V30's answer: a plan's runs, the checks it must run and its every diagnostic, or the erring lines. */
  readonly plan?: readonly Run[];
  readonly checks?: readonly Spec[];
  readonly said?: readonly Said[];
  readonly errs?: readonly string[];
  readonly omissible?: readonly string[];
  /**
   * The route's known departure: its issue, and a refusal's sentence, or the line it only warns at with that plan's runs
   * and the checks it must and may run; with its every diagnostic.
   */
  readonly held?: {
    readonly issue: string;
    readonly refused?: string;
    readonly at?: string;
    readonly runs?: readonly Run[];
    readonly checks?: readonly Spec[];
    readonly allowed?: readonly Spec[];
    readonly said?: readonly Said[];
  };
  readonly limit?: number;
}

const NAMED: Readonly<Record<string, Named>> = {
  // #4210's witnesses
  I01: { source: fn() + copy('v = f(v)\nsay "x"'), plan: [[A1, ["x"]]] },
  I02: { source: fn(undefined, ": integer") + copy('v = f(v)\nsay "x"'), plan: [[A1, ["x"]]] },
  I03: {
    source:
      fn("n: integer", "", "n + 1", "bump") +
      "let c = 0\n" +
      loop("c = bump(v)\nv = c\nsay v", "k, v", "dict[string, integer]"),
    plan: [
      [A1, ["2"]],
      [AX, []],
    ],
    // a pair loop's value owes its ingress check, with its warning, where it enters a written place (addendum 3)
    checks: [["c = bump(v)", "integer", "parameter 'n' of 'bump'"]],
    said: [["TSV041", "c = bump(v)"]],
  },
  I04: {
    source: fn("n: integer", "", "n + 1", "bump") + loop("let w = v\nw = bump(w)\nsay w"),
    plan: [[list(1), ["2"]]],
  },
  // a proved value's whole store through a call of itself: a plan
  A01: {
    source: fn() + copy("v = f(v)\nsay v"),
    plan: [
      [A1, ["2"]],
      [AX, []],
    ],
  },
  A02: { source: fn(undefined, ": integer") + copy("v = f(v)\nsay v"), plan: [[A1, ["2"]]] },
  A03: {
    source: fn() + loop("v = f(v)\nsay v"),
    plan: [
      [list(1), ["2"]],
      [list(), []],
      [list("x"), []],
    ],
  },
  A04: { source: fn(undefined, ": integer") + loop("v = f(v)\nsay v"), plan: [[list(1), ["2"]]] },
  A05: {
    source: fn() + loop("v = f(v)\nsay v", "k, v", "dict[string, integer]"),
    plan: [
      [A1, ["2"]],
      [AX, []],
    ],
    checks: [["v = f(v)", "integer", "parameter 'n' of 'f'"]],
    said: [["TSV041", "v = f(v)"]],
  },
  A06: {
    source: fn(undefined, ": integer") + loop("v = f(v)\nsay v", "k, v", "dict[string, integer]"),
    plan: [[A1, ["2"]]],
    held: { issue: "#1072", refused: "a check of a loop variable" },
  },
  A07: { source: fn() + "let c = 0\n" + copy("c = f(v)\nv = c\nsay v"), plan: [[A1, ["2"]]] },
  A08: { source: fn() + copy("let c = v\nv = f(c)\nsay v"), plan: [[A1, ["2"]]] },
  A09: { source: fn() + copy("v = f(v) + 1\nsay v"), plan: [[A1, ["3"]]] },
  A10: { source: fn(undefined, "", "[n + 1]") + copy("v = f(v)[0]\nsay v"), plan: [[A1, ["2"]]] },
  A11: {
    source: fn() + loop("v[0] = f(v[0])\nsay v[0]", "v", "list[list[integer]]"),
    plan: [[list(list(1)), ["2"]]],
  },
  A12: {
    source:
      fn() +
      'let d = input\nif d is not dict[string, integer] { exit }\nlet v = d["a"]\nv = f(v)\nsay v\nexit\n',
    plan: [
      [A1, ["2"]],
      [3, []],
    ],
  },
  A13: { source: fn() + copy("v = f(n: v)\nsay v"), plan: [[A1, ["2"]]] },
  A14: {
    source: fn() + "let d = 1\nif d is integer {\n  let v = d\n  v = f(v)\n  say v\n}\nexit\n",
    plan: [[0, ["2"]]],
  },
  A15: {
    source: fn("n: number", "", "n + 0.5") + copy("v = f(v)\nsay v", "dict[string, number]"),
    plan: [[dict({ a: 1.5 }), ["2"]]],
  },
  A16: {
    source: fn("n: string", "", 'n + "b"') + copy("v = f(v)\nsay v", "dict[string, string]"),
    plan: [[dict({ a: "a" }), ["ab"]]],
  },
  A17: { source: fn() + copy("v = f(v)\nsay v\nsay f(2)"), plan: [[A1, ["2", "3"]]] },
  A18: { source: fn(undefined, ": integer", "n") + copy("v = f(v)\nsay v"), plan: [[A1, ["1"]]] },
  // V30 §12: `v` widens to a number
  A19: { source: fn("n: number") + copy("v = f(v)\nsay v"), plan: [[A1, ["2"]]] },
  A20: {
    source: fn() + fn("m: integer", "", "f(m)", "g") + copy("v = g(v)\nsay v"),
    plan: [[A1, ["2"]]],
  },
  B01: { source: fn(undefined, "", "1") + copy("v = f(v)\nsay v"), plan: [[A1, ["1"]]] },
  B02: { source: fn() + copy("v = f(v + 0)\nsay v"), plan: [[A1, ["2"]]] },
  B03: { source: fn("n") + copy("v = f(v)\nsay v"), plan: [[A1, ["2"]]] },
  // `f`'s result decides `v` (ADR 0021 1.2, r4-462): the outside value stored into it is checked there, with V30 §13's
  // warning (r4-570)
  B04: {
    source: fn() + "let v = input\nif v is integer {\n  v = f(v)\n  say v\n}\nexit\n",
    plan: [
      [1, ["2"]],
      ["x", [], "let v = input"],
    ],
    checks: [["let v = input", "integer", "'v'"]],
    said: [["TSV041", "let v = input"]],
  },
  B05: { source: fn() + "let d = [1]\nlet v = d[0]\nv = f(v)\nsay v\nexit\n", plan: [[0, ["2"]]] },
  B06: {
    source: fn() + copy('let c = d["b"]\nv = f(c)\nsay v'),
    plan: [[dict({ a: 1, b: 5 }), ["6"]]],
  },
  B07: { source: fn() + copy("v += f(v)\nsay v"), plan: [[A1, ["3"]]] },
  B08: { source: "function f { return 1 }\n" + loop("v = f()\nsay v"), plan: [[list(1), ["1"]]] },
  B09: { source: loop("v = v + 1\nsay v"), plan: [[list(1), ["2"]]] },
  // a proof reaching a written place outside every cycle: a number where an integer is written (V30 §12)
  C01: {
    source:
      "function relay(x: number) { return x }\nif input is integer {\n  let w: integer = relay(input)\n  say w\n}\nexit\n",
    errs: ["let w: integer = relay(input)"],
    held: {
      issue: "#3853",
      at: "let w: integer = relay(input)",
      runs: [
        [1, ["1"]],
        ["x", []],
      ],
      checks: [["let w: integer = relay(input)", "integer", "'w'"]],
      // a silent check of the host global passed to `relay`'s written parameter
      allowed: [["let w: integer = relay(input)", "number", "parameter 'x' of 'relay'"]],
      said: [["TSV041", "let w: integer = relay(input)"]],
    },
  },
  C02: {
    source:
      "function relay(x: number) { return x }\nlet v = 1\nif input is integer {\n  v = input\n}\nlet w: integer = relay(v)\nsay w\nexit\n",
    errs: ["let w: integer = relay(v)"],
  },
  C03: {
    source:
      "function relay(x: number) { return x }\nlet v = 1\nif input is integer {\n  v = input\n  let w: integer = relay(v)\n  say w\n}\nexit\n",
    errs: ["let w: integer = relay(v)"],
  },
  C04: {
    source:
      "function relay(x: number) { return x }\nfunction one { return 1 }\nlet v = one()\nif input is integer {\n  v = input\n}\nlet w: integer = relay(v)\nsay w\nexit\n",
    errs: ["let w: integer = relay(v)"],
  },
  D01: {
    source:
      "function relay(x: number, k: integer) {\n  if k > 0 { return relay(x, k - 1) }\n  return x\n}\nif input is integer {\n  let w: integer = relay(input, 2)\n  say w\n}\nexit\n",
    errs: ["let w: integer = relay(input, 2)"],
    held: {
      issue: "#3853",
      at: "let w: integer = relay(input, 2)",
      runs: [
        [1, ["1"]],
        ["x", []],
      ],
      checks: [["let w: integer = relay(input, 2)", "integer", "'w'"]],
      // a silent check of the host global passed to `relay`'s written parameter
      allowed: [["let w: integer = relay(input, 2)", "number", "parameter 'x' of 'relay'"]],
      said: [["TSV041", "let w: integer = relay(input, 2)"]],
    },
  },
  D02: {
    source:
      "function add(a: integer, b: integer) { return a + b }\nlet acc = 0\nlet xs = input\nif xs is list[integer] {\n  for v in xs {\n    acc = add(acc, v)\n  }\n}\nsay acc\nexit\n",
    plan: [
      [list(1, 2), ["3"]],
      [list(), ["0"]],
    ],
  },
  D03: {
    source:
      "function add(a: number, b: number) { return a + b }\nlet acc = 0\nlet xs = input\nif xs is list[integer] {\n  for v in xs {\n    let w: integer = add(acc, v)\n    acc = w\n  }\n}\nsay acc\nexit\n",
    errs: ["let w: integer = add(acc, v)"],
    held: {
      issue: "#3853",
      at: "let w: integer = add(acc, v)",
      runs: [
        [list(1, 2), ["3"]],
        [list(), ["0"]],
      ],
      checks: [["let w: integer = add(acc, v)", "integer", "'w'"]],
      said: [["TSV041", "let w: integer = add(acc, v)"]],
    },
  },
  // wrong code and outside data
  E01: { source: fn(undefined, "", '"text"') + copy("v = f(v)\nsay v"), errs: ["v = f(v)"] },
  E02: { source: fn("n: string", "", "1") + copy("v = f(v)\nsay v"), errs: ["v = f(v)"] },
  E03: {
    source: fn(undefined, "", "n / 2") + copy("v = f(v)\nlet w: integer = v\nsay w"),
    errs: ["let w: integer = v"],
    held: {
      issue: "#3853",
      at: "let w: integer = v",
      runs: [
        [A1, [], "let w: integer = v"],
        [AX, []],
      ],
      checks: [["let w: integer = v", "integer", "'w'"]],
      said: [["TSV041", "let w: integer = v"]],
    },
  },
  E04: {
    source: fn() + copy("v = f(v)\nsay v").replace(/exit\n$/, "say f(input)\nexit\n"),
    plan: [
      [1, ["2"]],
      [A1, ["2"], "say f(input)"],
    ],
    checks: [["say f(input)", "integer", "parameter 'n' of 'f'"]],
    said: [["TSV041", "say f(input)"]],
  },
  E05: {
    source:
      fn() +
      'let d = input\nif d is dict[string, integer] {\n  d = input\n  let v = d["a"]\n  v = f(v)\n  say v\n}\nexit\n',
    plan: [
      [A1, ["2"]],
      [AX, []],
    ],
    // `d` is outside data again: its entry is checked where it is stored into `v` and passed to `f`, each check with
    // its warning; the entry read warns that `d` may have no elements and may be a list `"a"` cannot index
    checks: [
      ['let v = d["a"]', "integer", "'v'"],
      ["v = f(v)", "integer", "parameter 'n' of 'f'"],
    ],
    said: [
      ["TSV041", 'let v = d["a"]'],
      ["TSV043", 'let v = d["a"]'],
      ["TSV043", 'let v = d["a"]'],
      ["TSV041", "v = f(v)"],
    ],
  },
  // V30 §12: `v = 1.5` makes `v` a number, which misfits `f`'s integer
  E06: { source: fn() + copy("v = 1.5\nv = f(v)\nsay v"), errs: ["v = f(v)"] },
  F01: { source: fn() + loop("if v is integer {\n  v = f(v)\n}\nsay v"), plan: [[list(1), ["2"]]] },
  F02: {
    source:
      fn() +
      "let d = input\nif d.a is integer {\n  let c = [d]\n  let v = c[0].a\n  v = f(v)\n  say v\n}\nexit\n",
    plan: [
      [{ kind: "object", properties: [{ name: "a", value: 1 }] }, ["2"]],
      [{ kind: "object", properties: [{ name: "a", value: "x" }] }, []],
    ],
    // a property of outside data may be missing (TSV043); its copy owes its ingress check where it enters `f`
    checks: [["v = f(v)", "integer", "parameter 'n' of 'f'"]],
    said: [
      ["TSV043", "if d.a is integer {"],
      ["TSV043", "let v = c[0].a"],
      ["TSV041", "v = f(v)"],
    ],
  },
  F03: {
    source: fn("n") + copy("if v != null {\n  v = f(v)\n}\nsay v"),
    plan: [
      [A1, ["2"]],
      [AX, []],
    ],
  },
  // the class that moves: a guard whose proof the cycle's open solve does not keep
  G01: { source: numbers("let w: integer = v\nsay w"), errs: ["let w: integer = v"] },
  G02: {
    source:
      fn("n: number", "", "n + 0.5") +
      copy("v = f(v)\nlet w: integer = v\nsay w", "dict[string, number]"),
    errs: ["let w: integer = v"],
  },
  G03: {
    source: numbers("let w: integer = floor(v)\nsay w"),
    plan: [
      [A1, ["2"]],
      [dict({ a: 1.5 }), ["2"]],
    ],
  },
  G04: {
    source: numbers("let w: string = v\nsay w", "dict[string, integer]", fn()),
    errs: ["let w: string = v"],
  },
  G05: { source: numbers("let w: string = v\nsay w"), errs: ["let w: string = v"] },
  G06: {
    source: "function whole(x: integer) { return x }\n" + numbers("say whole(v)"),
    errs: ["say whole(v)"],
  },
  // ADR 0021 rule 1.5: `x` is a number in this call, returned where an integer is written
  G07: {
    source: "function back(x): integer { return x }\n" + numbers("say back(v)"),
    errs: ["function back(x): integer { return x }"],
  },
  G08: { source: numbers('if v { say "y" }'), errs: ['if v { say "y" }'] },
  G09: {
    source:
      'function f(n: string) { return n + "x" }\n' +
      copy("v = f(f(v))\nlet w: integer = 0\nw += v\nsay w", "dict[string, string]"),
    errs: ["w += v"],
  },
  G10: { source: numbers("let w: list[integer] = v\nsay w"), errs: ["let w: list[integer] = v"] },
  G11: {
    source:
      "function f(n: boolean) {\n  let m = n\n  return m\n}\n" +
      copy("v = f(f(v))\nlet w: integer = v\nsay w", "dict[string, boolean]"),
    errs: ["let w: integer = v"],
  },
  G12: { source: numbers('repeat v { say "x" }'), errs: ['repeat v { say "x" }'] },
  G13: {
    source:
      'function f(n: number) { return n + 0.5 }\nfunction main: integer {\n  let d = input\n  if d is dict[string, number] {\n    let v = d["a"]\n    v = f(f(v))\n    return v\n  }\n  return 0\n}\nsay main()\nexit\n',
    errs: ["return v"],
  },
  T01: {
    source: copy("let w: integer = 0\nw += v\nsay w", "dict[string, string]"),
    errs: ["w += v"],
  },
  T02: {
    source: copy("let w: list[integer] = v\nsay w", "dict[string, number]"),
    errs: ["let w: list[integer] = v"],
  },
  // #4238: a use after a rejected store may lose its error; lines 7 and 9 err whatever the store
  L01: {
    source: lost('v + "bad"'),
    globals: ["input", "gate"],
    errs: ['if gate { v = "wrong" }', 'q = v + "bad"'],
    omissible: ["if q { say q }"],
  },
  L02: {
    source: lost("v + 1"),
    globals: ["input", "gate"],
    errs: ['if gate { v = "wrong" }', "if q { say q }"],
  },
  // without the call, the base's own form of #4238 drops the store's error instead
  L03: {
    source: lost('v + "bad"').replace("  v = f(f(v))\n", ""),
    globals: ["input", "gate"],
    errs: ['q = v + "bad"'],
    omissible: ['if gate { v = "wrong" }', "if q { say q }"],
  },
  L04: {
    source: lost('v + "bad"').replace('  if gate { v = "wrong" }\n', ""),
    globals: ["input", "gate"],
    errs: ['q = v + "bad"'],
    omissible: ["if q { say q }"],
  },
  // #4242: `v` starts as the tested cell's copy, which its test decides (V30 §12, report 53475 clause 2), as the direct
  // read `let v = d.a` does; a written result's later store fits it, and `null` makes it optional (V30 §18). Today's
  // checker plans N01 and N02 with no diagnostic, one check (integer, at `v = f(v)…` as `n` of `f`), and says 3, or 1
  // under `gate`.
  N01: nullRow("function f(n: integer): list[integer] { return [n + 1] }", "v = f(v)[0]"),
  N02: nullRow("function f(n: integer): integer { return n + 1 }", "v = f(v)"),
  // its control: an inferred result
  N03: nullRow("function f(n: integer) { return [n + 1] }", "v = f(v)[0]"),
  // a store replacing the cell leaves `v`'s start unproved: the written result decides it, and the outside value `v`
  // starts from owes its check there, as in any variable without a written type, its use warned (ruling 54990)
  N04: nullRow("function f(n: integer): list[integer] { return [n + 1] }", "v = f(v)[0]", true),
  // the work limit's own refusal: every mode past a small allowance
  W01: { source: fn() + copy("v = f(v)\nsay v"), limit: 200 },
};

/**
 * A row of the `null` store after a written place's feedback: V30's plan, its copy below a literal owing its ingress
 * check where it enters `f` (r4-462); where `box[0] = input` replaces the cell first, the written result decides `v`:
 * the check of its start, its start and its use warned.
 */
function nullRow(declaration: string, feed: string, replaceCell = false): Named {
  const replaced = replaceCell ? "  box[0] = input\n" : "";
  const source = `${declaration}\nlet d = input\nif d.a is integer {\n  let box = [d]\n${replaced}  let v = box[0].a\n  ${feed}\n  if gate { v = null }\n  say (v otherwise 0) + 1\n}\nexit\n`;
  return {
    source,
    globals: ["input", "gate"],
    plan: [
      [OBJECT_1, ["3"], undefined, false],
      [OBJECT_1, ["1"], undefined, true],
    ],
    checks: [
      ...(replaceCell ? [["let v = box[0].a", "integer|null", "'v'"] as const] : []),
      [feed, "integer", "parameter 'n' of 'f'"],
    ],
    said: [
      ["TSV043", "if d.a is integer {"],
      ...(replaceCell ? [["TSV041", "let v = box[0].a"] as const] : []),
      ["TSV043", "let v = box[0].a"],
      ["TSV041", feed],
      ["TSV043", "if gate { v = null }"],
      ...(replaceCell ? [["TSV043", "say (v otherwise 0) + 1"] as const] : []),
    ],
  };
}

function lost(right: string): string {
  return `function f(n: number) { return n + 0.5 }\nlet d = input\nif d.a is number {\n  let c = [d]\n  let v = c[0].a\n  v = f(f(v))\n  if gate { v = "wrong" }\n  let q = 1\n  q = ${right}\n  if q { say q }\n}\nexit\n`;
}

const specs = (source: string, list: readonly Spec[] | undefined): Check[] =>
  (list ?? []).map(([line, type, place]) => checkAt(source, line, type, place));
const diagnostics = (source: string, list: readonly Said[] | undefined): Diagnostic[] =>
  (list ?? []).map(([code, line, severity]) => said(source, line, code, severity));

function runs(source: string, list: readonly Run[]): Fixture[] {
  return list.map(([input, says, failsAt, gate]) => ({
    globals: gate === undefined ? { input } : { input, gate },
    says,
    failsAt: failsAt === undefined ? [] : [lineOf(source, failsAt)],
  }));
}

function answer(row: Named): Answer {
  const at = (line: string): number => lineOf(row.source, line);
  if (row.limit !== undefined) return { verdict: "limit" };
  if (row.errs !== undefined)
    return { verdict: "error", sites: row.errs.map(at), omissible: (row.omissible ?? []).map(at) };
  return {
    verdict: "plan",
    checks: specs(row.source, row.checks),
    allowed: [],
    diagnostics: diagnostics(row.source, row.said),
    runs: runs(row.source, row.plan!),
  };
}

function heldAnswer(row: Named, held: NonNullable<Named["held"]>): Answer {
  if (held.refused !== undefined) return { verdict: "refused", what: held.refused };
  return {
    verdict: "warned",
    at: lineOf(row.source, held.at!),
    checks: specs(row.source, held.checks),
    allowed: specs(row.source, held.allowed),
    diagnostics: diagnostics(row.source, held.said),
    runs: runs(row.source, held.runs ?? []),
  };
}

/** Every named row. */
export function namedRows(): WrittenProofRow[] {
  return Object.entries(NAMED).map(([name, row]) => ({
    name,
    source: row.source,
    globals: row.globals ?? ["input"],
    expected: answer(row),
    ...(row.held === undefined
      ? {}
      : { held: { issue: row.held.issue, route: heldAnswer(row, row.held) } }),
    ...(row.limit === undefined ? {} : { limit: row.limit }),
  }));
}
