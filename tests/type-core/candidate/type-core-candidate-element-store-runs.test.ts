// The runs of element stores on the candidate route (#3706, cut 1): one row per effect class, each run stated by V30
// before either compiler runs.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { spanIn } from "../../helpers/type-core-answer-pairs.js";
import { runGlobals } from "../../helpers/type-core-route.js";

/** What a run does: says these texts and ends, fails with a code at a span (`spanIn`'s form), or waits after saying. */
type Ran =
  | { readonly says: readonly string[] }
  | { readonly fails: string; readonly at: string }
  | { readonly waits: readonly string[] };

/**
 * An element store, one row per effect class: the plan's checks (`field@line type place`) and each run's result, stated
 * by V30 §5 before either compiler runs. A place is today's plan's words, but the mixed-path row's: the route's
 * `pathPhrase` (`store-contracts.ts`), today "an element of this list".
 */
interface EffectRow {
  readonly name: string;
  readonly source: string;
  readonly checks?: readonly string[];
  readonly runs: readonly (readonly [Readonly<Record<string, SerializableRuntimeValue>>, Ran])[];
}

const RHS = (body: string): string => `function rhs {\n  ${body}\n  return 2\n}\n`;
const KEY = (body: string, returned = "0"): string =>
  `function key {\n  ${body}\n  return ${returned}\n}\n`;
const VAL = 'function val {\n  say "RHS"\n  return 2\n}\n';
const L = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const SET = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "set",
  items,
});
const NONE = {};
const CHECKED = (line: number, place: string): Pick<EffectRow, "checks" | "runs"> => ({
  checks: [`typeCheck@${line} integer ${place}`],
  runs: [
    [{ hostValue: 2 }, { says: ["2"] }],
    [{ hostValue: 2.5 }, { fails: "TSR058", at: "hostValue" }],
  ],
});

/** The checks of what outside stores on `lines` bring where a later store types a part of the variable (V30 §12). */
const PART_CHECKED = (place: string, ...lines: number[]): readonly string[] =>
  lines.map((line) => `partChecks@${line} integer ${place}`);

const EFFECT_ROWS: readonly EffectRow[] = [
  {
    name: "a call in the value replaces the root: used where the path leads after the value",
    source: `let xs = [[8]]\n${RHS("xs = [[9]]")}xs[0][0] = rhs()\nsay xs[0][0]`,
    runs: [[NONE, { says: ["2"] }]],
  },
  {
    name: "the same, compound: the element is read before the value runs",
    source: `let xs = [[8]]\n${RHS("xs = [[9]]")}xs[0][0] += rhs()\nsay xs[0][0]`,
    runs: [[NONE, { says: ["10"] }]],
  },
  {
    name: "a call in the value empties the root: a step gone when used is that error then",
    source: `let xs = [[8]]\n${RHS("xs = []")}xs[0][0] = rhs()`,
    runs: [[NONE, { fails: "TSR025", at: "«xs[0]»[0] = rhs()" }]],
  },
  {
    name: "a call in the value removes the final position",
    source: `let xs = [8]\n${RHS("xs = []")}xs[0] = rhs()`,
    runs: [[NONE, { fails: "TSR025", at: "xs[«0»] = rhs()" }]],
  },
  {
    name: "a call in the value changes the final receiver's kind",
    source: `let xs = hostValue\n${RHS("xs = hostOther")}xs[0] = rhs()`,
    checks: PART_CHECKED("an element of 'xs'", 1, 3),
    runs: [
      [
        { hostValue: L(8), hostOther: 3 },
        { fails: "TSR005", at: "«xs[0]» = rhs()" },
      ],
      [
        { hostValue: L(8), hostOther: SET(1) },
        { fails: "TSR004", at: "«xs[0]» = rhs()" },
      ],
    ],
  },
  {
    name: "a call in the value changes a step's receiver's kind",
    source: `let xs = hostValue\n${RHS("xs = hostOther")}xs[0][0] = rhs()`,
    checks: PART_CHECKED("an element of an element of 'xs'", 1, 3),
    runs: [
      [
        { hostValue: L(L(8)), hostOther: L(3) },
        { fails: "TSR005", at: "«xs[0][0]» = rhs()" },
      ],
      [
        { hostValue: L(L(8)), hostOther: 3 },
        { fails: "TSR008", at: "«xs[0]»[0] = rhs()" },
      ],
    ],
  },
  {
    name: "a call in the value changes a key's variable: a key runs once",
    source: `let k = 0\nlet xs = [8, 9]\n${RHS("k = 1")}xs[k] = rhs()\nsay xs[0]\nsay xs[1]`,
    runs: [[NONE, { says: ["2", "9"] }]],
  },
  {
    name: "a call in the value replaces an element on the path",
    source: `let xs = [[8], [9]]\n${RHS("xs[0] = [5]")}xs[0][0] = rhs()\nsay xs[0][0]`,
    runs: [[NONE, { says: ["2"] }]],
  },
  {
    name: "a call stores into a list an operand already holds: the operand is the list as read",
    source:
      "let xs = [1]\nfunction g {\n  xs[0] = 9\n  return 0\n}\nlet ys = [xs, [g()]]\nsay ys[0][0]\nsay xs[0]",
    runs: [[NONE, { says: ["1", "9"] }]],
  },
  {
    name: "a call in the key replaces the root: the last step is checked after its key",
    source: `let xs = []\n${KEY("xs = [8]")}xs[key()] = 2\nsay xs[0]`,
    runs: [[NONE, { says: ["2"] }]],
  },
  {
    name: "a call in the key empties the root: checked when resolved, before the value",
    source: `let xs = [8]\n${KEY("xs = []")}${VAL}xs[key()] = val()`,
    runs: [[NONE, { fails: "TSR025", at: "xs[«key()»] = val()" }]],
  },
  {
    name: "a call in a step's key changes the root: the step is resolved on the variable as it is then",
    source: `let xs = [[8], [9]]\n${KEY("xs = [[7]]", "1")}xs[key()][0] = 5\nsay xs[0][0]`,
    runs: [[NONE, { fails: "TSR025", at: "xs[«key()»][0] = 5" }]],
  },
  {
    name: "a call in a step's key changes the root's kind",
    source: `let xs = hostValue\n${KEY("xs = hostOther")}xs[key()][0] = 5\nsay xs[0]`,
    checks: PART_CHECKED("an element of an element of 'xs'", 1, 3),
    runs: [
      [
        { hostValue: L(L(8)), hostOther: 3 },
        { fails: "TSR008", at: "«xs[key()]»[0] = 5" },
      ],
      [{ hostValue: L(L(8)), hostOther: L(L(1)) }, { says: ["[5]"] }],
    ],
  },
  {
    name: "a later key's call changes an earlier key's variable: the earlier key was evaluated first",
    source: `let k = 0\nlet xs = [[8], [9]]\n${KEY("k = 1")}xs[k][key()] = 2\nsay xs[0][0]\nsay xs[1][0]`,
    runs: [[NONE, { says: ["2", "9"] }]],
  },
  {
    name: "a call in the key, compound: the element is read when the last key has run",
    source: `let xs = [8]\n${KEY("xs = [5]")}xs[key()] += 1\nsay xs[0]`,
    runs: [[NONE, { says: ["6"] }]],
  },
  {
    // (a button in the value is lowered as an ask is, and fails alike)
    name: "an ask in the value: the path is resolved before a value that pauses",
    source: 'let xs = []\nxs[0] = askNumber "Go"',
    runs: [[NONE, { fails: "TSR025", at: "xs[«0»] = askNumber" }]],
  },
  {
    name: "an ask in the key: the key runs before its position is checked",
    source: 'let xs = []\nxs[askInteger "Go"] = 1',
    runs: [[NONE, { waits: ["Go"] }]],
  },
  {
    name: "a call below a text template",
    source: `let xs = [["a"]]\n${RHS('xs = [["b"]]')}xs[0][0] = "\${rhs()}"\nsay xs[0][0]`,
    runs: [[NONE, { says: ["2"] }]],
  },
  {
    name: "a call below a type test",
    source: `let xs = [[true]]\n${RHS("xs = [[false]]")}xs[0][0] = rhs() is integer\nsay xs[0][0]`,
    runs: [[NONE, { says: ["true"] }]],
  },
  {
    name: "a set selector's member: the selector gives a copy",
    source: "let xs = hostValue\nxs.first[0][0] = 1\nsay xs.first[0][0]",
    checks: PART_CHECKED("an element of an element of an element of 'xs'", 1),
    runs: [[{ hostValue: SET(L(L(8))) }, { says: ["8"] }]],
  },
  {
    name: "a dict from a `fromJson` literal",
    source: 'let d = fromJson("{\\"a\\": 1}", default: hostValue)\nd["a"] = 2\nsay d["a"]',
    // (the text parses, so the default is not read)
    checks: PART_CHECKED("an element of 'd'", 1),
    runs: [[{ hostValue: 2 }, { says: ["2"] }]],
  },
  {
    name: "a call in the value removes a dict's key: a store into a key that is gone adds it",
    source: `let d = fromJson("{\\"a\\": 1}", default: hostValue)\nfunction rhs {\n  d = fromJson("{\\"b\\": 1}", default: hostValue)\n  return 2\n}\nd["a"] = rhs()\nsay d["a"]`,
    checks: PART_CHECKED("an element of 'd'", 1, 3),
    runs: [[{ hostValue: 2 }, { says: ["2"] }]],
  },
  {
    name: "the same at a step: the step's key is gone",
    source: `let d = fromJson("{\\"a\\": [8]}", default: hostValue)\nfunction rhs {\n  d = fromJson("{\\"b\\": [8]}", default: hostValue)\n  return 2\n}\nd["a"][0] = rhs()`,
    checks: PART_CHECKED("an element of an element of 'd'", 1, 3),
    runs: [[{ hostValue: 2 }, { fails: "TSR061", at: '«d["a"]»[0] = rhs()' }]],
  },
  {
    name: "a parenthesis in the target: the final key's faults are at the key as written",
    source: "let xs = [8]\nxs[(hostValue)] = 1\nsay xs[0]",
    runs: [
      [{ hostValue: 2 }, { fails: "TSR025", at: "xs[«(hostValue)»]" }],
      [{ hostValue: "text" }, { fails: "TSR024", at: "xs[«(hostValue)»]" }],
    ],
  },
  {
    name: "an effect-free form in the value: a list literal",
    source: "let xs = [[8]]\nxs[0] = [hostValue]\nsay xs[0][0]",
    checks: ["cellCheck@2 integer an element of an element of 'xs'"],
    runs: [
      [{ hostValue: 2 }, { says: ["2"] }],
      [{ hostValue: 2.5 }, { fails: "TSR058", at: "[«hostValue»]" }],
    ],
  },
  {
    name: "an effect-free form in a key: `otherwise`",
    source: "let xs = [8]\nxs[hostValue otherwise 0] = 1\nsay xs[0]",
    runs: [
      [{ hostValue: 2 }, { fails: "TSR025", at: "hostValue otherwise 0" }],
      [{ hostValue: "text" }, { fails: "TSR024", at: "hostValue otherwise 0" }],
      [{ hostValue: null }, { says: ["1"] }],
    ],
  },
  {
    name: "a checked store on a typed parameter",
    source: "function f(xs: integer[]) {\n  xs[0] = hostValue\n  say xs[0]\n}\nf([8])",
    ...CHECKED(2, "an element of 'xs'"),
  },
  {
    name: "a checked store on a property",
    source: "let o = {rows: [8]}\no.rows[0] = hostValue\nsay o.rows[0]",
    ...CHECKED(2, "an element of 'o.rows'"),
  },
  {
    name: "a checked store on a global in a function's body",
    source: "let xs = [8]\nfunction f {\n  xs[0] = hostValue\n}\nf()\nsay xs[0]",
    ...CHECKED(3, "an element of 'xs'"),
  },
  {
    name: "a checked store on a mixed path",
    source: "let xs = [{rows: [[8]]}]\nxs[0].rows[0][0] = hostValue\nsay xs[0].rows[0][0]",
    ...CHECKED(2, "an element of an element of 'rows' of an element of 'xs'"),
  },
  {
    name: "a checked store on a function's own `let`",
    source: "function f {\n  let xs = [8]\n  xs[0] = hostValue\n  say xs[0]\n}\nf()",
    ...CHECKED(3, "an element of 'xs'"),
  },
  {
    name: "a store into the list a `for` visits: the loop visits the list as it was",
    source: "let xs = [1, 2]\nfor x in xs {\n  xs[1] = 9\n  say x\n}\nsay xs.join()",
    runs: [[NONE, { says: ["1", "2", "1, 9"] }]],
  },
  {
    name: "a compound store of text joins it",
    source: 'let xs = ["a"]\nxs[0] += "b"\nsay xs[0]',
    runs: [[NONE, { says: ["ab"] }]],
  },
  {
    name: "a receiver in parentheses is the variable it holds",
    source: "let xs = [1]\n(xs)[0] = 2\nsay xs[0]",
    runs: [[NONE, { says: ["2"] }]],
  },
  {
    name: "a checked compound store checks the sum it stores, at the statement",
    source: "let xs = [1]\nxs[0] += hostValue\nsay xs[0]",
    checks: ["typeCheck@2 integer an element of 'xs'"],
    runs: [
      [{ hostValue: 2 }, { says: ["3"] }],
      [{ hostValue: 2.5 }, { fails: "TSR058", at: "«xs[0] += hostValue»" }],
    ],
  },
  // (the held records that wait at their first ask, with a host flag where the ask was, so that each run reaches the
  // store the record is for)
  {
    name: "r46/ingress/after-element-store/known's store, its flag a host value",
    source: "let flagHost = hostOther\nlet v = [1]\nif flagHost { v = [1] }\nv[0] = 2\nsay v[0]",
    runs: [
      [{ hostOther: true }, { says: ["2"] }],
      [{ hostOther: false }, { says: ["2"] }],
    ],
  },
  {
    name: "r46/ingress/after-element-store/external's store, its flag a host value",
    source:
      "let flagHost = hostOther\nlet v = [1]\nif flagHost { v = hostValue }\nv[0] = 2\nsay v[0]",
    checks: ["typeCheck@3 list<integer> 'v'"],
    runs: [
      [{ hostOther: false, hostValue: 3 }, { says: ["2"] }],
      [{ hostOther: true, hostValue: L(5) }, { says: ["2"] }],
      [
        { hostOther: true, hostValue: 3 },
        { fails: "TSR058", at: "v = «hostValue»" },
      ],
    ],
  },
  {
    name: "r46/m3/sol-m3b/external-5's store, its flag a host value",
    source:
      "let flagHost = hostOther\nlet v = []\nif flagHost { v = hostValue }\nv[0] = 2\nsay v[0]",
    checks: ["typeCheck@3 list<integer> 'v'"],
    runs: [
      [
        { hostOther: false, hostValue: 3 },
        { fails: "TSR025", at: "v[«0»] = 2" },
      ],
      [{ hostOther: true, hostValue: L(5) }, { says: ["2"] }],
      [
        { hostOther: true, hostValue: 3 },
        { fails: "TSR058", at: "v = «hostValue»" },
      ],
    ],
  },
  {
    name: "3b/paths/fixed-index/changed's store, its flag a host value",
    source:
      "let flagHost = hostOther\nlet xs = [1, null]\nif xs[0] != null { if flagHost { xs[0] = null }\n repeat xs[0] {} }",
    runs: [
      [{ hostOther: true }, { fails: "TSR043", at: "repeat «xs[0]» {}" }],
      [{ hostOther: false }, { says: [] }],
    ],
  },
  // (a whole-number use after a widening store that may not have applied: a check, TSR058 where it did, #3067; the
  // variable and the property are `main`'s controls)
  {
    name: "a variable widened under a branch, then a whole-number use",
    source: "let c = hostValue is integer\nlet x = 1\nif c { x = 2.5 }\nlet i: integer = x",
    checks: ["typeCheck@4 integer 'i'"],
    runs: [
      [{ hostValue: 2 }, { fails: "TSR058", at: "integer = «x»" }],
      [{ hostValue: "t" }, { says: [] }],
    ],
  },
  {
    name: "a property widened under a branch, then a whole-number use",
    source:
      "let c = hostValue is integer\nlet o = {n: 1}\nif c { o.n = 2.5 }\nlet i: integer = o.n",
    checks: ["typeCheck@4 integer 'i'"],
    runs: [
      [{ hostValue: 2 }, { fails: "TSR058", at: "integer = «o.n»" }],
      [{ hostValue: "t" }, { says: [] }],
    ],
  },
  {
    name: "an element widened under a branch, then a whole-number use",
    source:
      "let c = hostValue is integer\nlet xs = [1]\nif c { xs[0] = 2.5 }\nlet i: integer = xs[0]",
    checks: ["typeCheck@4 integer 'i'"],
    runs: [
      [{ hostValue: 2 }, { fails: "TSR058", at: "integer = «xs[0]»" }],
      [{ hostValue: "t" }, { says: [] }],
    ],
  },
  {
    name: "an element widened, then a whole-number use of it",
    source: "let xs = [1]\nxs[0] = 2.5\nlet i: integer = xs[0]",
    checks: ["typeCheck@3 integer 'i'"],
    runs: [[NONE, { fails: "TSR058", at: "integer = «xs[0]»" }]],
  },
  {
    name: "an element widened, then a count of another",
    source: "let xs = [1, 2]\nxs[0] = 2.5\nrepeat xs[1] {}",
    runs: [[NONE, { says: [] }]],
  },
  {
    name: "an element widened, then a whole-number use of another",
    source: "let xs = [1, 2]\nxs[0] = 2.5\nlet i: integer = xs[1]",
    checks: ["typeCheck@3 integer 'i'"],
    runs: [[NONE, { says: [] }]],
  },
  // (a store into a `for` loop's variable or through one, whose declaration is the loop's, `DECLARED`; #3762, #3874)
  {
    name: "a variable store into a loop variable",
    source: "let xs = [8]\nfor x in xs {\n  x = hostValue\n  say x\n}",
    checks: ["typeCheck@3 integer 'x'"],
    runs: [
      [{ hostValue: 2 }, { says: ["2"] }],
      [{ hostValue: "bad" }, { fails: "TSR058", at: "hostValue" }],
    ],
  },
  {
    name: "a property store into a loop variable",
    source: "let xs = [{ n: 8 }]\nfor row in xs {\n  row.n = hostValue\n  say row.n\n}",
    checks: ["typeCheck@3 integer 'row.n'"],
    runs: [
      [{ hostValue: 2 }, { says: ["2"] }],
      [{ hostValue: "bad" }, { fails: "TSR058", at: "hostValue" }],
    ],
  },
  {
    name: "a variable store into a range loop's variable",
    source: "for x in 2..=2 {\n  x = hostValue\n  say x\n}",
    checks: ["typeCheck@2 integer 'x'"],
    runs: [
      [{ hostValue: 3 }, { says: ["3"] }],
      [{ hostValue: "bad" }, { fails: "TSR058", at: "hostValue" }],
    ],
  },
  {
    name: "an element store into a loop variable, nested in the loop's body",
    source:
      'let rows: integer[][] = [[1]]\nfor row in rows {\n  if hostOther {\n    say "no"\n  } else if true {\n    row[0] = hostValue\n  }\n  say row.join()\n}',
    checks: ["typeCheck@6 integer an element of 'row'"],
    runs: [
      [{ hostOther: false, hostValue: 2 }, { says: ["2"] }],
      [
        { hostOther: false, hostValue: "bad" },
        { fails: "TSR058", at: "hostValue" },
      ],
    ],
  },
  {
    name: "a compound element store into a loop variable",
    source: "let xs = [[8]]\nfor row in xs {\n  row[0] += hostValue\n  say row.join()\n}",
    checks: ["typeCheck@3 integer an element of 'row'"],
    runs: [
      [{ hostValue: 2 }, { says: ["10"] }],
      [{ hostValue: 2.5 }, { fails: "TSR058", at: "row[0] += hostValue" }],
    ],
  },
];

/** A plan's runs, each with its globals, as `ran` states them (`spanIn`'s form for a failure's place in `source`). */
function assertRuns(plan: InstructionPlan, source: string, runs: EffectRow["runs"]): void {
  for (const [globals, ran] of runs) {
    const span = "fails" in ran ? spanIn(source, ran.at) : null;
    const actual = runGlobals(plan, globals);
    assert.deepEqual(
      { status: actual.status, failure: actual.failure, said: actual.said.map(({ text }) => text) },
      {
        status: "says" in ran ? "halted" : "failed",
        failure: "fails" in ran ? `${ran.fails}@${span!.start}:${span!.end}` : null,
        said: "says" in ran ? ran.says : "waits" in ran ? ran.waits : [],
      },
      JSON.stringify(globals),
    );
  }
}

for (const row of EFFECT_ROWS)
  test(`an element store runs as V30 §5 says: ${row.name} (#3706)`, () => {
    const source = `${row.source}\nexit\n`;
    const plan = compileProjectWithBackend(
      [{ path: "main.tease", source }],
      { globals: ["hostValue", "hostOther"] },
      CORE_BACKEND,
    ).plan;
    assert.ok(plan !== null, source);
    assert.deepEqual(
      planCheckList(plan).map(
        ({ field, line, type, place }) => `${field}@${line} ${type} ${place}`,
      ),
      row.checks ?? [],
    );
    assertRuns(plan, source, row.runs);
  });
