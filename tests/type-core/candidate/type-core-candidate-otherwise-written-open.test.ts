// The fallback of an `otherwise` whose left has a written type open where it is read, on the candidate route (#5075):
// the result has the left's type (V30 §18, ADR 0021 7.1), whose open part (V30 §13) settles nothing where it is read
// (rule 1.1). A left of no written type is held to the fallback's type (#4217) and an independent contribution keeps its
// effect (rule 1.6): the declaration keeps its check, as a named read through a store does (#5170).

import assert from "node:assert/strict";
import test from "node:test";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { runGlobals } from "../../helpers/type-core-route.js";

const OPEN = "let fallback: list? = null\n";
const LOAD = 'load("k", default: fallback)';
const TEXT: SerializableRuntimeValue = { kind: "list", items: ["a"] };
const OBJECT = (v: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "object",
  properties: [{ name: "v", value: v }],
});
const JOIN = "let w: object? = hostValue\nlet a = w otherwise {v: 2}\n";
const CHOICES = 'function choices: list {\n  return ["Ada", null]\n}\n';
const CHOSEN = "let n = choices()[0] otherwise fromJson(hostValue, default: 0)\n";

/**
 * A run: the host values (`hostValue`, `hostOther`, `hostIndex`, `null` where left out), the stored `k`, and what the
 * run says, or the failure it stops with at `n`'s value.
 */
type Run = readonly [
  hosts: readonly [SerializableRuntimeValue, SerializableRuntimeValue, SerializableRuntimeValue?],
  k: SerializableRuntimeValue | null,
  said: string,
];

/**
 * A row: its source, whose `let n = …` the test reads, whether that declaration keeps its integer check, its runs,
 * and the other checks the plan keeps (a field, at the first text in the source its check starts at).
 */
type Row = readonly [
  name: string,
  source: string,
  checked: boolean,
  runs: readonly Run[],
  kept?: readonly (readonly [field: string, at: string])[],
];

const ROWS: readonly Row[] = [
  // (V30 §40: a literal's entry at a key it holds is the only value)
  [
    "a dict literal's entry at a key it holds",
    'let w: list? = hostValue\nlet n = (dict{first: w, second: [hostOther]}.get("first", default: [hostOther]) otherwise [2])[0]\nsay n',
    false,
    [
      [[TEXT, "oak"], null, "a"],
      [[null, "oak"], null, "2"],
    ],
  ],
  // (a load whose default is a written open list, V30 §25, its storage expectation kept, and the same read through a
  // copy and a `null` fallback)
  [
    "a written default",
    `${OPEN}let n = (${LOAD} otherwise [2])[0]\nsay n`,
    false,
    [[[null, null], TEXT, "a"]],
    [["storageLoad.type", "load("]],
  ],
  [
    "a copy of the place",
    `${OPEN}let m = (${LOAD} otherwise [2])[0]\nlet n = m\nsay n`,
    false,
    [[[null, null], TEXT, "a"]],
  ],
  [
    "a null fallback between",
    `${OPEN}let n = ((${LOAD} otherwise null) otherwise [2])[0]\nsay n`,
    false,
    [[[null, null], TEXT, "a"]],
  ],
  // (ADR 0021 rule 6.2: another load of the literal key declares its type)
  [
    "another load's declaration",
    'let signature: list? = load("k", default: null)\nlet n = (load("k", default: null) otherwise [2])[0]\nsay n',
    false,
    [[[null, null], TEXT, "a"]],
  ],
  // (rule 7.1: the inner result has the written left's type, whichever arm runs)
  [
    "a written left over a host fallback",
    "let w: list? = hostValue\nlet n = ((w otherwise [hostOther]) otherwise [2])[0]\nsay n",
    false,
    [
      [[null, "a"], null, "a"],
      [[{ kind: "list", items: ["b"] }, null], null, "b"],
    ],
  ],
  [
    "a written left only null",
    "let hidden: list? = null\nlet n = ((hidden otherwise [hostValue]) otherwise [2])[0]\nsay n",
    false,
    [[["a", null], null, "a"]],
  ],
  [
    "a written object's property",
    "let o: object? = hostValue\nlet n = (o otherwise {v: 2}).v\nsay n",
    false,
    [[[OBJECT("a"), null], null, "a"]],
  ],
  // (#5075's second script: the written default's own `1` sits in its open element and decides nothing, V30 §25)
  [
    "a written default holding a value, after a save",
    'let fallback: list? = [1]\nsave ["new"] as "k"\nlet n = (load("k", default: fallback) otherwise [2])[0]\nsay n',
    false,
    [[[null, null], null, "new"]],
  ],
  // (#5170: a named read at the type it inherits keeps its check; the host value is still checked at its store)
  [
    "an inherited written type",
    "let s = hostValue\nlet hidden: list? = null\nif false {\n  s = hidden\n}\nlet n = (s otherwise [2])[0]\nsay n",
    true,
    [[[TEXT, null], null, "TSR058"]],
    [["typeCheck", "let s = hostValue"]],
  ],
  [
    "a load through a property",
    `${OPEN}let box = {values: ${LOAD}}\nlet n = (box.values otherwise [2])[0]\nsay n`,
    true,
    [[[null, null], TEXT, "TSR058"]],
  ],
  // (a cell of a literal holding the load, V30 §12)
  [
    "a load in a literal's cell",
    `${OPEN}let n = ([${LOAD}][0] otherwise [2])[0]\nsay n`,
    false,
    [[[null, null], TEXT, "a"]],
  ],
  // (a written copy as the governed right: both arms have the left's open property, V30 §18, ADR 0021 7.1)
  [
    "a written copy as the governed right",
    "let w: object? = hostValue\nlet p: object = {v: 29}\nlet q = p\nlet n = (w otherwise q).v\nsay n",
    false,
    [
      [[OBJECT("a"), null], null, "a"],
      [[null, null], null, "29"],
    ],
  ],
  // (a list `+` whose operands are all written open readers, V30 §§16, 25, ruling 63247)
  [
    "two written readers joined",
    'let w: list? = null\nlet n = (([load("k", default: w)] + [fromJson(toJson([hostOther]), default: w)])[hostIndex] otherwise [29])[0]\nsay n',
    false,
    [
      [[null, "b", 1], TEXT, "b"],
      [[null, "b", 0], TEXT, "a"],
    ],
  ],
  // (the cell a fixed selector reads, V30 §§12, 16)
  [
    "a list literal's fixed cell",
    "let w: list? = hostValue\nlet n = ([w, [hostOther]][0] otherwise [2])[0]\nsay n",
    false,
    [[[TEXT, "b"], null, "a"]],
  ],
  [
    "a get's fixed cell",
    "let w: list? = hostValue\nlet n = ([w, [hostOther]].get(0, default: null) otherwise [2])[0]\nsay n",
    false,
    [[[TEXT, "b"], null, "a"]],
  ],
  // (an empty literal has no element: it brings nothing there)
  [
    "a get's empty default",
    "let w: list? = hostValue\nlet n = (([w].get(hostOther, default: []) otherwise [hostValue]) otherwise [2])[0]\nsay n",
    false,
    [[[TEXT, 0], null, "a"]],
  ],
  // the controls: a host left or beside a written arm, a written arm never given, an untyped parse beside a written arm, a
  // computed key, a `get`'s untyped entry or default (#4217; V30 §§13, 16, 25), a written list `+` host data or a stored
  // list's cell beside or replaced by an untyped one (#5170), an untyped join stored over one or copied beside one, a
  // governed default beside an untyped entry (rule 1.6), and a field the reader takes from the load's default (V30 §25)
  [
    "a host left",
    "let n = (hostValue otherwise [2])[0]\nsay n",
    true,
    [[[TEXT, null], null, "TSR058"]],
  ],
  [
    "a host beside a written arm",
    "let hidden: list? = null\nlet n = ((hostValue otherwise hidden) otherwise [2])[0]\nsay n",
    true,
    [[[TEXT, null], null, "TSR058"]],
  ],
  [
    "a written arm never given",
    "let hidden: list? = null\nlet n = (([hostValue] otherwise hidden) otherwise [2])[0]\nsay n",
    true,
    [[["a", null], null, "TSR058"]],
  ],
  [
    "an untyped parse beside a written arm",
    'let hidden: list? = null\nlet n = ((fromJson(toJson(["a"]), default: null) otherwise hidden) otherwise [2])[0]\nsay n',
    true,
    [[[null, null], null, "TSR058"]],
  ],
  [
    "a computed key with a written default",
    `${OPEN}let key = "k"\nlet n = (load(key, default: fallback) otherwise [2])[0]\nsay n`,
    true,
    [[[null, null], TEXT, "TSR058"]],
  ],
  [
    "a get's untyped entry",
    "let hidden: list? = null\nlet n = ([[hostValue]].get(hostOther, default: hidden) otherwise [2])[0]\nsay n",
    true,
    [[["a", 0], null, "TSR058"]],
  ],
  // (V30 §40: a later entry whose key only the run knows may be the one at "first")
  [
    "a get's untyped entry at a key only the run knows",
    'let w: list? = hostValue\nlet n = (dict{first: w, "${hostOther}": [hostIndex]}.get("first", default: [9]) otherwise [2])[0]\nsay n',
    true,
    [[[null, "first", "oak"], null, "TSR058"]],
  ],
  [
    "a get's untyped default",
    "let w: list? = hostValue\nlet n = ([w].get(hostOther, default: [hostValue]) otherwise [2])[0]\nsay n",
    true,
    [[[TEXT, 0], null, "TSR058"]],
  ],
  [
    "a stored list's cell beside an untyped one",
    "let w: list? = hostValue\nlet a = w otherwise [hostOther]\nlet box = [a, [hostOther]]\nlet n = (box[hostIndex] otherwise [2])[0]\nsay n",
    true,
    [[[TEXT, "b", 1], null, "TSR058"]],
  ],
  [
    "a written list joined with host data",
    "let w: list = hostValue\nlet n = ([w + [hostValue]].get(hostOther, default: null) otherwise [2])[0]\nsay n",
    true,
    [[[TEXT, 0], null, "TSR058"]],
  ],
  [
    "a load of a written default joined with host data",
    'let w: list = []\nlet n = ([load("k", default: w) + [hostOther]].get(hostIndex, default: null) otherwise [2])[0]\nsay n',
    true,
    [[[null, "b", 0], TEXT, "TSR058"]],
  ],
  [
    "a stored singleton replaced by an untyped one",
    "let w: list? = hostValue\nlet box = [w]\nbox = [[hostOther]]\nlet n = (box[0] otherwise [2])[0]\nsay n",
    true,
    [[[TEXT, "b"], null, "TSR058"]],
  ],
  [
    "a stored join overwritten with an untyped one",
    `${JOIN}a = hostOther otherwise {v: 3}\nlet n = a.v\nsay n`,
    true,
    [[[null, OBJECT("b")], null, "TSR058"]],
  ],
  [
    "a cell beside an untyped join's copy",
    "let w: object? = hostValue\nlet b = hostOther otherwise {v: 9}\nlet a = [b, w otherwise {v: 7}]\nlet n = a[hostIndex].v\nsay n",
    true,
    [
      // (the copy's text field meets the literal's `integer`, decided by `b`, at its cell as the literal is built, also
      // where the script reads its sibling: V30 §12, r4-509; a whole number there fits)
      [[OBJECT("a"), null, 0], null, "TSR058 w otherwise {v: 7}"],
      [[OBJECT(5), null, 0], null, "9"],
    ],
  ],
  [
    "a governed default beside an untyped entry",
    "let w: list? = hostValue\nlet n = ([[hostOther]].get(hostIndex, default: w otherwise [3]) otherwise [2])[0]\nsay n",
    true,
    [[[TEXT, "b", 0], null, "TSR058"]],
  ],
  [
    "a field the reader takes from the default",
    'let signature: object? = load("k", default: {v: hostValue})\nlet n = ([load("k", default: {v: hostValue})].get(hostOther, default: null) otherwise {v: 2}).v\nsay n',
    true,
    [[[null, 0], OBJECT("a"), "TSR058"]],
  ],
  // (a property no default names, `null` or an object without it, keeps the stored value's, under the written `object` the key declares)
  [
    "a field no default names",
    'let signature: object? = load("k", default: null)\nlet n = (load("k", default: null) otherwise {v: 2}).v\nsay n',
    false,
    [[[null, null], OBJECT("a"), "a"]],
  ],
  [
    "a field an object default lacks",
    'let signature: object? = load("k", default: null)\nlet n = (load("k", default: {q: 9}) otherwise {v: 2}).v\nsay n',
    false,
    [
      [
        [null, null],
        {
          kind: "object",
          properties: [
            { name: "q", value: 9 },
            { name: "v", value: "a" },
          ],
        },
        "a",
      ],
    ],
  ],
  // (rule 1.6 and #5170: an untyped entry, a copy or a reader's default that is an expression beside or before a governed
  // value keeps the check, as a written closed element does, V30 §13)
  [
    "an untyped entry beside a governed default",
    "let w: object? = hostValue\nlet n = [{v: hostOther}].get(hostIndex, default: w otherwise {v: 29}).v\nsay n",
    true,
    [
      [[OBJECT("a"), "b", 0], null, "TSR058"],
      [[OBJECT("a"), 13, 0], null, "13"],
    ],
  ],
  [
    "a written copy beside a governed default",
    "let w: object? = hostValue\nlet p: object = {v: hostOther}\nif hostIndex == 2 {\n  p = {v: 37}\n}\nlet q = p\nlet n = [q].get(hostIndex, default: w otherwise {v: 29}).v\nsay n",
    true,
    [
      [[OBJECT("a"), "b", 0], null, "TSR058"],
      [[OBJECT("a"), 13, 0], null, "13"],
    ],
  ],
  [
    "a load whose default is an expression",
    'let w: object? = hostValue\nlet n = load("k", default: w otherwise {v: 29}).v\nsay n',
    true,
    [[[OBJECT("c"), null], OBJECT("b"), "TSR058"]],
  ],
  [
    "a parse whose default is an expression",
    "let w: list? = hostValue\nlet n = fromJson(toJson([hostOther]), default: w otherwise [29])[0]\nsay n",
    true,
    [
      [[null, "b"], null, "TSR058"],
      [[null, 13], null, "13"],
    ],
  ],
  [
    "a chained default",
    'let hidden: list? = null\nlet n = (load("missing", default: load("k", default: hidden)) otherwise [9])[0]\nsay n',
    true,
    [[[null, null], TEXT, "TSR058"]],
  ],
  [
    "a nullable written list of integers",
    "let w: list[integer]? = null\nlet n = ((w otherwise [hostOther]) otherwise [29])[0]\nsay n",
    true,
    [
      // (`w`'s written type checks its own fallback, there, r4-484)
      [[null, "b"], null, "TSR058 [hostOther]"],
      [[null, 13], null, "13"],
    ],
  ],
  // (a written list result's element through an unwritten copy, beside a fallback that brings outside data: a left of
  // no written type keeps the fallback's type, 63965 on #4217)
  [
    "a copy of a written list result's element beside outside data",
    `${CHOICES}let cell = choices()[0]\nlet n = cell otherwise fromJson(hostValue, default: 0)\nsay n`,
    true,
    [[["5", null], null, "TSR058"]],
  ],
];

for (const [name, body, checked, runs, kept = []] of ROWS)
  test(`a fallback after a written open left gives no type: ${name}`, () => {
    const source = `${body}\nexit\n`;
    const start = source.indexOf("let n = ");
    const end = source.indexOf("\n", start);
    for (const mode of HELD_MODES) {
      const at = `${name}, ${mode.name}`;
      const compiled = mode.run(() =>
        publishedRoute([{ path: "main.tease", source }], ["hostValue", "hostOther", "hostIndex"]),
      );
      assert.ok(compiled.plan !== null && compiled.plan !== "outside", `${at}: a plan`);
      assert.deepEqual(
        compiled.diagnostics.filter((d) => d.severity === "error"),
        [],
        at,
      );
      const checks = planCheckList(compiled.plan);
      const declared = checks
        .filter(
          (check) => check.field === "typeCheck" && check.offset === start && check.end === end,
        )
        .map((check) => check.type);
      assert.deepEqual(declared, checked ? ["integer"] : [], `${at}: the declaration's check`);
      for (const [field, text] of kept)
        assert.ok(
          checks.some((check) => check.field === field && check.offset === source.indexOf(text)),
          `${at}: the ${field} check at ${text}`,
        );
      for (const [[hostValue, hostOther, hostIndex = null], k, said] of runs) {
        const ran = runGlobals(
          compiled.plan,
          { hostValue, hostOther, hostIndex },
          k === null ? [] : [{ key: "k", value: k }],
        );
        if (said.startsWith("TSR")) {
          // (at the declaration's value, or at the text after the code)
          const [code, ...words] = said.split(" ");
          const text = words.length === 0 ? undefined : words.join(" ");
          const site =
            text === undefined
              ? `${start + "let n = ".length}:${end}`
              : `${source.indexOf(text)}:${source.indexOf(text) + text.length}`;
          assert.equal(ran.failure, `${code}@${site}`, at);
        } else
          assert.deepEqual(
            ran.status === "halted" ? ran.said.map(({ text }) => text) : [ran.failure],
            [said],
            at,
          );
      }
    }
  });

// (r4-506: a written open left beside a fallback that brings outside data opens its place, which keeps the check of a
// use that needs a type, with V30 §13's warning)
test("a place a written open left opens is checked only where a use needs a type", () => {
  const source = `${CHOICES}${CHOSEN}repeat n {\n  say "body"\n}\nexit\n`;
  const start = source.indexOf("let n = ");
  const count = source.indexOf("repeat n") + "repeat ".length;
  for (const mode of HELD_MODES) {
    const compiled = mode.run(() =>
      publishedRoute([{ path: "main.tease", source }], ["hostValue"]),
    );
    assert.ok(compiled.plan !== null && compiled.plan !== "outside", `${mode.name}: a plan`);
    assert.deepEqual(
      planCheckList(compiled.plan).filter(
        (check) => check.field === "typeCheck" && check.offset === start,
      ),
      [],
      `${mode.name}: the declaration's check`,
    );
    assert.deepEqual(
      compiled.diagnostics.map(({ severity, code, span }) => [severity, code, span.start.offset]),
      [["warning", "TSV011", count]],
      mode.name,
    );
    const ran = runGlobals(compiled.plan, { hostValue: "5" }, []);
    assert.equal(ran.failure, `TSR043@${count}:${count + 1}`, mode.name);
  }
});
