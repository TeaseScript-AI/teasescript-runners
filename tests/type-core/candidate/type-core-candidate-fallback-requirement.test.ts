// docs/specifications/type-inference-accepted-record/contract.md#r4-484 (#3790, after #4646's r4-469): on the candidate
// route a fallback after a left or a `get` receiver with a written type is judged against it, by type, whatever it
// holds; any other keeps its family. Four held modes: V30's answer, or `main`'s where V30 does not decide.

import assert from "node:assert/strict";
import test from "node:test";

import type { InstructionPlan } from "../../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { at, summary } from "../../helpers/type-core/type-core-discharge-runtime-setup.js";

/** A play: the host globals, what it says, and where it fails (`[code, the text it stands at]`) or `null`. */
interface Play {
  readonly globals: Readonly<Record<string, SerializableRuntimeValue>>;
  readonly said: readonly string[];
  readonly fails: readonly [string, string] | null;
}

interface Row {
  readonly name: string;
  readonly source: string;
  /** TSV041's line where V30 gives the error; the route's named refusal; else the plays of the plan it gives. */
  readonly answer:
    { readonly error: number } | { readonly refused: string } | { readonly plays: readonly Play[] };
}

/** The route's refusal of a fallback only its receiving union could admit, under a guard on the left (#4667). */
const UNDECIDED =
  "a fallback only its receiving union could admit, after a guarded left, whose proof is not complete enough to decide that union";
const says = (...said: string[]): { readonly plays: readonly Play[] } => ({
  plays: [{ globals: {}, said, fails: null }],
});
const copy = "function copy(x) { return x }\n";
const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const dict = (a: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "dict",
  entries: [{ key: "a", value: a }],
});

const ROWS: readonly Row[] = [
  // a written local a scalar literal initializes: its written type, whatever it holds and wherever the result lands
  {
    name: "a written optional starting `null`, read in a text",
    source: 'let n: integer? = null\nsay "${n otherwise "x"}"',
    answer: { error: 2 },
  },
  {
    name: "a written `number` a whole literal initializes, into a union without fractions",
    source: "let n: number = 1\nlet r: integer | boolean = n otherwise true",
    answer: { error: 2 },
  },
  {
    name: "a written optional `number`, a whole fallback",
    source: 'let n: number? = null\nlet r = n otherwise 2\nsay "${r}"',
    answer: says("2"),
  },
  // a `get` directly on a written list or dict a literal initializes: its element type, present or missing
  {
    name: "an empty written list, a fraction default",
    source: "let a: list[integer] = []\nlet r = a.get(5, default: 1.5)",
    answer: { error: 2 },
  },
  {
    name: "a written optional element present as `null`, a text default",
    source: 'let a: list[integer?] = [null]\nlet r = a.get(0, default: "x")',
    answer: { error: 2 },
  },
  {
    name: "a written union dict's missing key, a text default",
    source:
      'let a: dict[string, number | string] = dict{ a: 1 }\nlet r = a.get("b", default: "s")\nsay "${r}"',
    answer: says("s"),
  },
  {
    name: "a written union dict's missing key, a host default",
    source:
      'let a: dict[string, integer | string] = dict{ a: 1 }\nlet r = a.get("b", default: replacement)\nsay "${r}"',
    answer: {
      plays: [
        { globals: { replacement: "four" }, said: ["four"], fails: null },
        { globals: { replacement: 2.5 }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  {
    name: "a written union dict's present key, a host default it skips",
    source:
      'let a: dict[string, integer | string] = dict{ a: 1 }\nlet r = a.get("a", default: replacement)\nsay "${r}"',
    answer: { plays: [{ globals: { replacement: true }, said: ["1"], fails: null }] },
  },
  // a fresh literal-key `load`: the key's declared type
  {
    name: "a fresh load of a declared key, another kind",
    source:
      'let seed: integer? = load("slot", default: null)\nlet r = load("slot", default: null) otherwise true',
    answer: { error: 2 },
  },
  // any other producer, and any program with a condition, switch or short-circuit logical use: a written left's type,
  // whatever it holds (#3790), else its family
  {
    name: "a written optional assigned again",
    source: 'let n: integer? = null\nn = null\nlet r = n otherwise "x"\nsay "${r}"',
    answer: { error: 3 },
  },
  {
    name: "a test of another value in the program",
    source:
      'let n: integer? = null\nlet m: integer? = null\nif m == null { say "m" }\nlet r = n otherwise "x"\nsay "${r}"',
    answer: { error: 4 },
  },
  {
    // (V30 takes it; no proof holds under the `or`, #4667, so the route refuses it by name)
    name: "a proof both arms of an `or` give",
    source:
      'let f: boolean = gate\nlet n: number = 1\nif (n is integer and f) or n is integer {\n  let r: integer | boolean = n otherwise true\n  say "${r}"\n}',
    answer: { refused: UNDECIDED },
  },
  // an identity call reads as its argument (r4-452): the value it gives is inferred, `main`'s answer, and a written
  // read beside it keeps its type; plain parentheses are no call
  {
    name: "an identity call as the left, another call widening its parameter",
    source: `${copy}let n: integer? = null\nlet sample = copy(2.5)\nsay "\${sample}"\nlet r = copy(n) otherwise 1.5\nsay "\${r}"`,
    answer: says("2.5", "1.5"),
  },
  {
    name: "an identity call as a get's receiver",
    source: `${copy}let a: list[integer] = [1]\nlet sample = copy([2.5])\nlet r = copy(a).get(4, default: 1.5)\nsay "\${r}"`,
    answer: says("1.5"),
  },
  {
    name: "an identity call around a load",
    source: `${copy}let seed: integer? = load("slot", default: null)\nlet sample = copy(2.5)\nlet r = copy(load("slot", default: null)) otherwise 1.5\nsay "\${r}"`,
    answer: says("1.5"),
  },
  {
    name: "an identity call as the initializer",
    source: `${copy}let n: integer? = copy(null)\nlet r = n otherwise "x"\nsay "\${r}"`,
    answer: { error: 3 },
  },
  {
    name: "an identity call as a list's initializer",
    source: `${copy}let a: list[integer] = copy([1])\nlet r = a.get(4, default: 1.5)\nsay "\${r}"`,
    answer: { error: 3 },
  },
  {
    name: "an identity call as a load's default",
    source: `${copy}let seed: integer? = load("slot", default: null)\nlet r = load("slot", default: copy(null)) otherwise 1.5\nsay "\${r}"`,
    answer: says("1.5"),
  },
  {
    // (each default is judged on its own, #5412)
    name: "a literal default after another load's default with an identity call",
    source: `${copy}let seed: list[integer?] = load("slots", default: [null])\nsay load("slots", default: [copy(null)])[0] otherwise 1.5\nsay load("slots", default: [null])[0] otherwise 1.5`,
    answer: { error: 4 },
  },
  {
    name: "an identity call as the fallback",
    source: `${copy}let n: integer? = null\nlet r = n otherwise copy(1.5)\nsay "\${r}"`,
    answer: { error: 3 },
  },
  {
    name: "an identity call as a load's key",
    source: `${copy}let seed: integer? = load("slot", default: null)\nlet r = load(copy("slot"), default: null) otherwise true\nsay "\${r}"`,
    answer: { plays: [{ globals: {}, said: [], fails: ["TSR058", "true"] }] },
  },
  {
    name: "an identity call around a host fallback",
    source: `${copy}let n: integer? = null\nlet r = n otherwise copy(replacement)\nsay "\${r}"`,
    answer: {
      plays: [
        { globals: { replacement: "four" }, said: [], fails: ["TSR058", "copy(replacement)"] },
      ],
    },
  },
  {
    name: "parentheses around the left",
    source: 'let n: integer? = null\nlet r = (n) otherwise "x"',
    answer: { error: 2 },
  },
  // #3790: a written left or `get` receiver, whatever its producer and the program around it (V30 §18)
  {
    name: "a written optional whole number from the host, a host fallback",
    source: 'let n: integer? = left\nlet r = n otherwise replacement\nsay "${r}"',
    answer: {
      plays: [
        { globals: { replacement: 3 }, said: ["3"], fails: null },
        { globals: { replacement: 2.5 }, said: [], fails: ["TSR058", "replacement"] },
        { globals: { replacement: "four" }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  {
    name: "a written optional number from the host, a host fallback",
    source: 'let n: number? = left\nlet r = n otherwise replacement\nsay "${r}"',
    answer: {
      plays: [
        { globals: { replacement: 3 }, said: ["3"], fails: null },
        { globals: { replacement: 2.5 }, said: ["2.5"], fails: null },
        { globals: { replacement: "four" }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  {
    name: "a written optional number holding a whole number on one way, a fraction",
    source: 'let n: number? = 1\nif gate {\n  n = null\n}\nsay "${n otherwise 2.5}"',
    answer: says("2.5"),
  },

  {
    name: "a written optional assigned `null` again, a host fallback",
    source: 'let n: integer? = left\nn = null\nlet r = n otherwise replacement\nsay "${r}"',
    answer: {
      plays: [
        { globals: { replacement: 3 }, said: ["3"], fails: null },
        { globals: { replacement: 2.5 }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  {
    name: "a written list's element read by an index, a host fallback",
    source:
      'let xs: list[integer?] = [null]\nif gate {\n  xs = [null, 1]\n}\nlet r = xs[0] otherwise replacement\nsay "${r}"',
    answer: {
      plays: [
        { globals: { replacement: 3 }, said: ["3"], fails: null },
        { globals: { replacement: 2.5 }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  {
    name: "a written list's missing element, a host default",
    source:
      'let a: list[integer] = [1]\nif gate {\n  a = [2]\n}\nlet r = a.get(5, default: replacement)\nsay "${r}"',
    answer: {
      plays: [
        { globals: { replacement: 3 }, said: ["3"], fails: null },
        { globals: { replacement: 2.5 }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  {
    name: "a written optional whole number landing in a written number",
    source: 'let n: integer? = left\nlet r: number = n otherwise replacement\nsay "${r}"',
    answer: { plays: [{ globals: { replacement: 2.5 }, said: ["2.5"], fails: null }] },
  },
  {
    name: "a written optional text from the host, a host fallback",
    source: 'let s: string? = left\nlet r = s otherwise replacement\nsay "${r}"',
    answer: {
      plays: [
        { globals: { replacement: "t" }, said: ["t"], fails: null },
        { globals: { replacement: 5 }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  // the look's and the design round's witnesses: an identity call beside or in a key, a written collection read as
  // `null` or empty, with a literal or a host fallback, an unrestricted element, and a leaf the written type keeps from
  // `null` (#5312)
  {
    name: "an identity call beside a written read",
    source: `${copy}say copy("marker")\nlet n: integer? = left\nlet r = n otherwise replacement\nsay "\${r}"`,
    answer: {
      plays: [
        { globals: { replacement: 2.5 }, said: ["marker"], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  {
    name: "an identity call in a written list's index",
    source: `${copy}let xs: list[integer?] = [left]\nlet r = xs[copy(0)] otherwise replacement\nsay "\${r}"`,
    answer: {
      plays: [{ globals: { replacement: 2.5 }, said: [], fails: ["TSR058", "replacement"] }],
    },
  },
  {
    name: "a written nested list assigned `null`, a host leaf",
    source:
      'let matrix: list[list[integer]]? = left\nmatrix = null\nlet r = (matrix otherwise [[replacement]])[0][0]\nsay "${r}"',
    answer: {
      plays: [
        { globals: { replacement: 3 }, said: ["3"], fails: null },
        { globals: { replacement: 2.5 }, said: [], fails: ["TSR058", "[[replacement]]"] },
        { globals: { replacement: null }, said: [], fails: ["TSR058", "[[replacement]]"] },
      ],
    },
  },
  {
    name: "a written nested list assigned `null`, a fraction leaf",
    source:
      "let matrix: list[list[integer]]? = left\nmatrix = null\nlet r = (matrix otherwise [[2.5]])[0][0]",
    answer: { error: 3 },
  },
  {
    name: "a written list assigned `null`, a host list",
    source:
      'let xs: list[integer]? = left\nxs = null\nlet r = xs otherwise replacement\nsay "${r[0]}"',
    answer: {
      plays: [
        { globals: { replacement: list(3) }, said: ["3"], fails: null },
        { globals: { replacement: list("a") }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  {
    name: "a written unrestricted list of whole numbers, a text element",
    source: 'let xs: list? = [1]\nlet r = xs otherwise ["s"]\nsay "${r[0]}"',
    answer: says("1"),
  },
  // round 1's witnesses: what the rule admits is what the selected fallback's check takes, at a typed result, into a
  // receiving union, at a host collection beside a literal one, and after a type test of the left
  {
    name: "a typed result read as `null`, a host list",
    source:
      'function pick: list[integer]? {\n  return null\n}\nlet r = pick() otherwise replacement\nsay "${r[0]}"',
    answer: {
      plays: [
        { globals: { replacement: list(3) }, said: ["3"], fails: null },
        { globals: { replacement: list(2.5) }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  {
    name: "a written list read as `null`, a host leaf into a receiving optional",
    source:
      'let xs: list[integer]? = left\nxs = null\nlet r: list[integer?] = xs otherwise [replacement]\nsay "${r[0]}"',
    answer: {
      plays: [
        { globals: { replacement: null }, said: ["null"], fails: null },
        { globals: { replacement: 2.5 }, said: [], fails: ["TSR058", "[replacement]"] },
      ],
    },
  },
  {
    name: "an empty written list of dicts, a host default into a receiving union",
    source:
      'let xs: list[dict[string, integer]] = []\nlet r: dict[string, integer | boolean | null] = xs.get(9, default: replacement)\nsay "${r["a"]}"',
    answer: {
      plays: [
        { globals: { replacement: dict(true) }, said: ["true"], fails: null },
        { globals: { replacement: dict(2.5) }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  {
    name: "a written nested list read as `null`, a host element before a literal one",
    source:
      'let xs: list[list[integer]]? = left\nxs = null\nlet r = xs otherwise [replacement, [1]]\nsay "${r[1][0]}"',
    answer: {
      plays: [
        { globals: { replacement: list(3) }, said: ["1"], fails: null },
        {
          globals: { replacement: { kind: "set", items: [3] } },
          said: [],
          fails: ["TSR058", "[replacement, [1]]"],
        },
      ],
    },
  },
  // a guard on the left or a get's receiver, decided or not: a fallback only a receiving union could admit, at any
  // depth, is refused by name (#4667, ruling 67540's final cut); one of the source's type, and a plain target, stay
  {
    name: "a written optional number a test proves whole, into a union without fractions",
    source:
      'let n: number? = left\nif n is integer {\n  let r: integer | boolean = n otherwise true\n  say "${r}"\n}',
    // (V30 takes it)
    answer: { refused: UNDECIDED },
  },
  {
    name: "a written optional number a test proves not whole, into a union without fractions",
    source:
      'let n: number? = left\nif n is not integer {\n  let r: integer | boolean = n otherwise true\n  say "${r}"\n}',
    // (V30 gives TSV041 at `true`)
    answer: { refused: UNDECIDED },
  },
  {
    name: "a written optional number under a decided test beside an `or`, a fallback outside its type, into a union",
    source:
      'let n: number? = left\nif (n == null or n is integer) and n is not string {\n  let r: integer | boolean = n otherwise true\n  say "${r}"\n}',
    answer: { refused: UNDECIDED },
  },
  {
    name: "a written optional number under an `or` test, a fallback outside its type, into a union",
    source:
      'let n: number? = left\nif n is integer or n == null {\n  let r: integer | boolean = n otherwise true\n  say "${r}"\n}',
    answer: { refused: UNDECIDED },
  },
  {
    name: "a written optional number under an `or` test, a fallback of its type, into a union",
    source:
      'let n: number? = left\nif n == null or n is not integer {\n  let r: integer | boolean = n otherwise 3\n  say "${r}"\n}',
    answer: says("3"),
  },
  {
    name: "a written dict of numbers under a test of its kind, an entry only the receiving union holds",
    source:
      'let xs: dict[string, number]? = left\nif xs is dict[string, integer]? {\n  let r: dict[string, integer | boolean] = xs otherwise dict{ a: true }\n  say "${r["a"]}"\n}',
    answer: { refused: UNDECIDED },
  },
  {
    name: "a written dict of numbers under a test of its kind, a host dict",
    source:
      'let xs: dict[string, number]? = left\nif xs is dict[string, integer]? {\n  let r: dict[string, integer | boolean] = xs otherwise replacement\n  say "${r["a"]}"\n}',
    answer: { refused: UNDECIDED },
  },
  {
    name: "a written optional number under a test of `null`, a `null` fallback into an optional union",
    source:
      'let n: number? = left\nif n == null {\n  let r: integer | boolean | null = n otherwise null\n  say "${r}"\n}',
    answer: says("null"),
  },
  {
    name: "a written dict of numbers under a test of `null`, a `null` entry only the receiving union holds",
    source:
      'let xs: dict[string, number]? = left\nif xs == null {\n  let r: dict[string, number | null] = xs otherwise dict{ a: null }\n  say "${r["a"]}"\n}',
    answer: { refused: UNDECIDED },
  },
  {
    name: "a written list under a test of its kind, a get default only the receiving union holds",
    source:
      'let ys: list[number] = []\nif ys is list[integer] {\n  let r: integer | boolean = ys.get(9, default: true)\n  say "${r}"\n}',
    answer: { refused: UNDECIDED },
  },
  {
    name: "a written optional whole number under a test of `null`, a fraction into a plain `number` (decision 66215)",
    source:
      'let n: integer? = left\nif n == null {\n  let r: number = n otherwise 2.5\n  say "${r}"\n}',
    answer: says("2.5"),
  },
  // a written collection whose element the receiving union does not hold, at each level: a literal and a host value
  // alike; one it holds takes the union's kinds
  {
    name: "a written dict of numbers read as `null`, a literal entry of another kind into a receiving union",
    source:
      'let xs: dict[string, number]? = left\nlet r: dict[string, integer | boolean | null] = xs otherwise dict{ a: true }\nsay "${r["a"]}"',
    answer: { error: 2 },
  },
  {
    name: "a written dict of numbers read as `null`, a host dict of another kind into a receiving union",
    source:
      'let xs: dict[string, number]? = left\nlet r: dict[string, integer | boolean | null] = xs otherwise replacement\nsay "${r["a"]}"',
    answer: {
      plays: [
        { globals: { replacement: dict(true) }, said: [], fails: ["TSR058", "replacement"] },
        { globals: { replacement: dict(null) }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  {
    name: "a written list of number dicts read as `null`, a host list of another kind into a receiving union",
    source:
      'let xs: list[dict[string, number]]? = left\nlet r: list[dict[string, integer | boolean | null]] = xs otherwise replacement\nsay "${r[0]["a"]}"',
    answer: {
      plays: [
        { globals: { replacement: list(dict(true)) }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  {
    name: "a written list of number dicts read as `null`, a host list of another kind into a union holding it",
    source:
      'let xs: list[dict[string, number]]? = left\nlet r: list[dict[string, number | boolean | null]] = xs otherwise replacement\nsay "${r[0]["a"]}"',
    answer: {
      plays: [{ globals: { replacement: list(dict(true)) }, said: ["true"], fails: null }],
    },
  },
  {
    name: "a written nested list, a `null` leaf",
    source: "let matrix: list[list[integer]]? = left\nlet r = (matrix otherwise [[null]])[0][0]",
    answer: { error: 2 },
  },
  {
    name: "a written nested list of optional whole numbers, a `null` leaf",
    source:
      'let matrix: list[list[integer?]]? = left\nlet r = (matrix otherwise [[null]])[0][0]\nsay "${r}"',
    answer: says("null"),
  },
  {
    name: "a written list's missing nested element, a `null` leaf",
    source:
      "let rows: list[list[list[integer]]] = [[[7]]]\nlet r = rows.get(4, default: [[null]])[0][0]",
    answer: { error: 2 },
  },
  {
    name: "an empty written list's missing element, a host default",
    source: 'let xs: list[integer] = []\nlet r = xs.get(7, default: replacement)\nsay "${r}"',
    answer: {
      plays: [{ globals: { replacement: 2.5 }, said: [], fails: ["TSR058", "replacement"] }],
    },
  },
  {
    name: "an empty written dict's missing entry, a host default",
    source:
      'let d: dict[string, integer] = dict{}\nlet r = d.get("k", default: replacement)\nsay "${r}"',
    answer: {
      plays: [{ globals: { replacement: 2.5 }, said: [], fails: ["TSR058", "replacement"] }],
    },
  },
  {
    name: "a written dict holding only `null`, a fraction default",
    source: 'let d: dict[string, integer?] = dict{ a: null }\nlet r = d.get("b", default: 2.5)',
    answer: { error: 2 },
  },
  {
    name: "a written dict's present `null` entry, a default it skips",
    source:
      'let d: dict[string, integer?] = dict{ a: null }\nlet r = d.get("a", default: 3)\nsay "${r}"',
    answer: says("null"),
  },
  {
    name: "a written dict of nested lists' missing entry, a host default",
    source:
      'let d: dict[string, list[list[integer]]] = dict{ a: [[1]] }\nlet r = d.get("b", default: replacement)\nsay "${r[0][0]}"',
    answer: {
      plays: [
        { globals: { replacement: list(list(3)) }, said: ["3"], fails: null },
        { globals: { replacement: list(list(2.5)) }, said: [], fails: ["TSR058", "replacement"] },
        { globals: { replacement: list(list(null)) }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  // a dict literal beside an opaque dict at a list's element: the written source's complete term checks both leaves
  {
    name: "a written list of dicts, a fallback list of a literal and a host dict",
    source:
      "let xs: list[dict[string, integer]]? = left\nsay toJson(xs otherwise [dict{}, replacement])",
    answer: {
      plays: [
        { globals: { replacement: dict(3) }, said: ['[{},{"a":3}]'], fails: null },
        {
          globals: { replacement: dict(2.5) },
          said: [],
          fails: ["TSR058", "[dict{}, replacement]"],
        },
      ],
    },
  },
  // a dict literal beside `null` holding a host leaf: no step assembles its level, which is checked whole (ruling 68735)
  {
    name: "a written list of optional dicts, a fallback list of `null` and a dict of a host leaf",
    source:
      "let xs: list[dict[string, integer]?]? = left\nsay toJson(xs otherwise [null, dict{a: replacement}])",
    answer: {
      plays: [
        { globals: { replacement: 3 }, said: ['[null,{"a":3}]'], fails: null },
        {
          globals: { replacement: 2.5 },
          said: [],
          fails: ["TSR058", "[null, dict{a: replacement}]"],
        },
      ],
    },
  },
  // the same level into a type whose kinds below it add to the source's: refused by name (#4667)
  {
    name: "a written list of optional dicts, the same fallback into a list of optional number dicts",
    source:
      "let xs: list[dict[string, integer]?]? = left\nlet r: list[dict[string, number]?] = xs otherwise [null, dict{a: replacement}]",
    answer: {
      refused:
        "a literal collection holding an opaque element only its receiving union's kinds below it could admit",
    },
  },
  // an unrestricted `list` is no union and adds nothing: the written source alone decides (ADR 0021 rule 7.3)
  {
    name: "a written list into an unrestricted list, a literal fraction fallback",
    source: "let xs: list[integer]? = left\nlet r: list = xs otherwise [2.5]",
    answer: { error: 2 },
  },
  {
    name: "a written list into an unrestricted list, a host fallback",
    source: "let xs: list[integer]? = left\nlet r: list = xs otherwise replacement\nsay toJson(r)",
    answer: {
      plays: [
        { globals: { replacement: list(3) }, said: ["[3]"], fails: null },
        { globals: { replacement: list(2.5) }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  // an unwritten whole number's fallback may be a fraction (ADR 0021 rules 1.2, 7); `r` holds an integer
  {
    name: "an unwritten list's optional whole number, a host fallback",
    source: 'let xs = [7, null]\nlet r = xs[1] otherwise replacement\nsay "${r}"',
    answer: {
      plays: [
        {
          globals: { replacement: 2.5 },
          said: [],
          fails: ["TSR058", "xs[1] otherwise replacement"],
        },
        { globals: { replacement: "four" }, said: [], fails: ["TSR058", "replacement"] },
      ],
    },
  },
  // each level's collection is the kind the unwritten left has there, whichever cell of the fallback shows it (#7438);
  // saved, so that the fallback's own check is the last
  {
    name: "an unwritten dict of lists, a host cell beside a literal one",
    source: `let a = dict{"a": [1]}\nif left == null { a = null }\nsave (a otherwise dict{"a": [1], "b": replacement}) as "k"\nsay "kept"`,
    answer: {
      plays: [
        { globals: { replacement: list(2) }, said: ["kept"], fails: null },
        {
          globals: { replacement: { kind: "set", items: [2] } },
          said: [],
          fails: ["TSR058", `dict{"a": [1], "b": replacement}`],
        },
      ],
    },
  },
  {
    name: "an unwritten dict of lists, a host value inside the literal cell",
    source: `let a = dict{"a": [1]}\nif left == null { a = null }\nsave (a otherwise dict{"b": [replacement]}) as "k"\nsay "kept"`,
    answer: {
      plays: [
        { globals: { replacement: 2 }, said: ["kept"], fails: null },
        {
          globals: { replacement: "two" },
          said: [],
          fails: ["TSR058", `dict{"b": [replacement]}`],
        },
      ],
    },
  },
  {
    name: "an unwritten list of dicts, a host value inside a dict beside `null`",
    source: `let a = [dict{"a": 1}]\nif left == null { a = null }\nsave (a otherwise [null, dict{"a": replacement}]) as "k"\nsay "kept"`,
    answer: {
      plays: [
        { globals: { replacement: 2 }, said: ["kept"], fails: null },
        {
          globals: { replacement: "two" },
          said: [],
          fails: ["TSR058", `[null, dict{"a": replacement}]`],
        },
      ],
    },
  },
  {
    name: "an unwritten list of dicts, a host cell before a literal one",
    source: `let a = [dict{"a": 1}]\nif left == null { a = null }\nsave (a otherwise [replacement, dict{"a": 1}]) as "k"\nsay "kept"`,
    answer: {
      plays: [
        { globals: { replacement: dict(2) }, said: ["kept"], fails: null },
        {
          globals: { replacement: list(2) },
          said: [],
          fails: ["TSR058", `[replacement, dict{"a": 1}]`],
        },
      ],
    },
  },
];

const GLOBALS = ["gate", "replacement", "left"];
const DEFAULTS: Readonly<Record<string, SerializableRuntimeValue>> = { gate: true, left: null };

/** What one row's route gives in one mode that its answer does not: each a line. */
function departures(row: Row, source: string, route: ReturnType<typeof publishedRoute>): string[] {
  if ("refused" in row.answer)
    return route.plan === "outside" && route.outside === row.answer.refused
      ? []
      : [`not refused by name: ${route.plan === "outside" ? route.outside : "answered"}`];
  if (route.plan === "outside") return [`refused: ${route.outside}`];
  const errors = route.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code}@${d.span.start.line + 1}`);
  if ("error" in row.answer) {
    const wanted = `TSV041@${row.answer.error}`;
    return route.plan === null && errors.includes(wanted)
      ? []
      : [`no ${wanted} (${errors.join(", ") || "a plan"})`];
  }
  if (route.plan === null) return [`no plan: ${errors.join(", ")}`];
  const plan: InstructionPlan = route.plan;
  return row.answer.plays.flatMap((play) => {
    const globals = { ...DEFAULTS, ...play.globals };
    const result = firstStop(plan, { globals });
    const ran = summary(result.events, result.status);
    const failure = play.fails === null ? null : `${play.fails[0]}@${at(source, play.fails[1])}`;
    return JSON.stringify(ran.said) === JSON.stringify(play.said) && ran.failure === failure
      ? []
      : [
          `${JSON.stringify(play.globals)}: said ${JSON.stringify(ran.said)}, failed ${ran.failure}`,
        ];
  });
}

test("a written left's or receiver's type is its fallback's requirement, any other keeping its family, in the four held modes (#3790)", () => {
  const found: string[] = [];
  for (const row of ROWS) {
    const source = `${row.source}\nexit\n`;
    for (const mode of HELD_MODES)
      for (const line of mode.run(() =>
        departures(row, source, publishedRoute([{ path: "main.tease", source }], GLOBALS)),
      ))
        found.push(`${row.name} [${mode.name}]: ${line}`);
  }
  assert.deepEqual(found, []);
});
