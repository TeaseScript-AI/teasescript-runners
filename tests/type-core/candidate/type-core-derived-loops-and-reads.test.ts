// Corrections of the derived oracle (#3706, #3777): a loop visits its source as it was when it started (V30 §23), a
// negative list position fails TSV045 as the runtime's `listPositionValue` does, an add keeps a copy of what it adds
// (V30 §16), and each copy shares nothing, so a store through one place of a value placed twice leaves the other as it
// was (ADR 0014). On each source, the oracle's run is the candidate route's, and both are the one stated.

import assert from "node:assert/strict";
import test from "node:test";
import { compileProjectWithBackend } from "../../../src/compiler.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { compactAnalysis, coreRequest } from "../../helpers/type-core-analysis.js";
import { derivedStores, plannedStores, runGlobals } from "../../helpers/type-core-route.js";
import { evaluateProject } from "../../helpers/type-core/derived/derived-transfers.js";
import { derive } from "../../helpers/type-core/derived/type-core-derived-checks.js";
import { syntaxOf } from "../../helpers/type-core/derived/type-core-derived.js";
import { OPTIONS } from "../../helpers/type-core/type-core-candidate-setup.js";

const READ = "let xs = [8]\nlet k = 0 - 1\nsay xs[k]\nexit\n";
const KEY = READ.indexOf("k]");

/** One list holding one list twice, as a host value: each call gives a new one. */
const SHARED = (): SerializableRuntimeValue => {
  const shared: SerializableRuntimeValue = { kind: "list", items: [1] };
  return { kind: "list", items: [shared, shared] };
};

/**
 * Each source and its run: how it ends, its failure (`code@start:end`) and what it says; then its host value, and
 * whether the oracle runs it twice on that one value, as the records loop passes it.
 */
const CASES: readonly (readonly [
  string,
  string,
  string,
  string | null,
  readonly string[],
  (() => SerializableRuntimeValue)?,
  true?,
])[] = [
  [
    "a store into the list a loop visits",
    "let rows = [{n: 1}, {n: 2}]\nfor row in rows {\n  rows[1].n = 9\n  say row.n\n}\nexit\n",
    "halted",
    null,
    ["1", "2"],
  ],
  ["a negative position at a read", READ, "failed", `TSV045@${KEY}:${KEY + 1}`, []],
  [
    "a path read after its key or argument ran, a calculated value before",
    "let xs = [1]\nlet ys = [1]\nlet zs = [1]\nfunction g {\n  xs = [9]\n  ys = [9]\n  zs = [9]\n  return 0\n}\n" +
      "say xs[g()]\nys = [1]\nsay ys.get(g(), default: 4)\nzs = [1]\nsay [zs[0]][g()]\nexit\n",
    "halted",
    null,
    ["9", "9", "1"],
  ],
  [
    "an add of a list its source then sorts",
    "let part = [2, 1]\nlet xs = []\nxs.add(part)\npart.sort()\nsay xs[0][0]\nexit\n",
    "halted",
    null,
    ["2"],
  ],
  [
    "an addAll of a list whose element its source then sorts",
    "let part = [2, 1]\nlet whole = [part]\nlet xs = []\nxs.addAll(whole)\nwhole[0].sort()\nsay xs[0][0]\nexit\n",
    "halted",
    null,
    ["2"],
  ],
  // (one value placed twice, then a store through one place, #3777: the other keeps its value)
  ...(
    [
      [
        "an object in a list twice",
        "let o = {n: 1}\nlet rows = [o, o]\nrows[0].n = 9\nsay rows[1].n",
      ],
      ["a list literal of one list twice", "let a = [1]\nlet b = [a, a]\nb[0][0] = 9\nsay b[1][0]"],
      ["a join of a list with itself", "let a = [[1]]\nlet c = a + a\nc[0][0] = 9\nsay c[1][0]"],
      ["a variable's store", "let a = [1]\nlet b = [[0]]\nb = [a, a]\nb[0][0] = 9\nsay b[1][0]"],
      [
        "an element store of a join",
        "let a = [[1]]\nlet xss = [[[0]]]\nxss[0] = a + a\nxss[0][0][0] = 9\nsay xss[0][1][0]",
      ],
      [
        "a compound store of an element with itself",
        "let x3 = [[[1]]]\nx3[0] += x3[0]\nx3[0][1][0] = 9\nsay x3[0][0][0]",
      ],
      [
        "a returned literal",
        "let a = [1]\nfunction f: list[list[integer]] {\n  return [a, a]\n}\nlet r = f()\nr[0][0] = 9\nsay r[1][0]",
      ],
      [
        "an argument returned",
        "let a = [1]\nfunction f(p: list[list[integer]]): list[list[integer]] {\n  return p\n}\nlet r = f([a, a])\nr[0][0] = 9\nsay r[1][0]",
      ],
      ["a loop's visit", "let a = [1]\nfor row in [[a, a]] {\n  row[0][0] = 9\n  say row[1][0]\n}"],
      [
        "one element read twice",
        "let xss = [[1]]\nlet b = [xss[0], xss[0]]\nb[0][0] = 9\nsay b[1][0]",
      ],
      [
        "a parameter's default",
        "let a = [1]\nfunction f(p: list[list[integer]] = [a, a]): list[list[integer]] {\n  return p\n}\nlet r = f()\nr[1][0] = 9\nsay r[0][0]",
      ],
      [
        "an operand held across a call that stores into its source",
        "let o = {n: 1}\nfunction g {\n  o.n = 9\n  return 0\n}\nlet p = {a: o, b: g()}\nsay p.a.n",
      ],
    ] as const
  ).map(([name, source]) => [name, `${source}\nexit\n`, "halted", null, ["1"]] as const),
  [
    "a list in a list twice, one sorted",
    "let a = [3, 1]\nlet b = [a, a]\nb[0].sort()\nsay b[1].join()\nexit\n",
    "halted",
    null,
    ["3, 1"],
  ],
  [
    "a list in a list twice, a loop after a store through one",
    "let a = [1]\nlet b = [a, a]\nfor row in b {\n  b[1][0] = 9\n  say row[0]\n}\nsay b[0][0]\nexit\n",
    "halted",
    null,
    ["1", "1", "1"],
  ],
  [
    "a host list holding one list twice",
    "let b = hostValue\nb[0][0] = 9\nsay b[1][0]\nexit\n",
    "halted",
    null,
    ["1"],
    SHARED,
  ],
  [
    "a host list read twice",
    "let b = [hostValue, hostValue]\nb[0][0] = 9\nsay b[1][0]\nexit\n",
    "halted",
    null,
    ["1"],
    () => ({ kind: "list", items: [1] }),
  ],
  [
    "a host list stored into, read before and after",
    "say hostValue[0]\nhostValue[0] = 9\nsay hostValue[0]\nexit\n",
    "halted",
    null,
    ["1", "9"],
    () => ({ kind: "list", items: [1] }),
    true,
  ],
  [
    "a dict's entry stored by key, then a new key",
    'let d = dict{"a": 1}\nd["a"] += 2\nd["b"] = 4\nsay d.keys.join()\nsay d.values.join()\nexit\n',
    "halted",
    null,
    ["a, b", "3, 4"],
  ],
  [
    "a join consumed before a later read changes its source",
    "let xs = [[1]]\nsay (xs + xs).contains([xs[0].removeFirst()])\nexit\n",
    "halted",
    null,
    ["true"],
  ],
  [
    "a checked store into a list's element",
    "let xs: list[integer] = [1]\nxs[0] = hostValue\nexit\n",
    "failed",
    "TSR058@36:45",
    [],
    () => 2.5,
  ],
  [
    "a checked store into a dict's entry",
    'let d: dict[string, integer] = dict{a: 1}\nd["a"] = hostValue\nexit\n',
    "failed",
    "TSR058@51:60",
    [],
    () => 2.5,
  ],
  [
    "a checked store into a nullable list's element",
    "let xs: list[integer]? = [1]\nxs[0] = hostValue\nexit\n",
    "failed",
    "TSR058@37:46",
    [],
    () => 2.5,
  ],
  [
    "a checked compound store into a dict a typed function returns",
    'function make: dict[string, integer] { return dict{a: 1} }\nlet d = make()\nd["a"] += hostValue\nexit\n',
    "failed",
    "TSR058@74:93",
    [],
    () => 2.5,
  ],
];

for (const [name, source, status, failure, said, host, twice] of CASES)
  test(`the derived oracle: ${name}, as the candidate route runs it`, () => {
    const files = [{ path: "main.tease", source }];
    const plan = compileProjectWithBackend(files, OPTIONS, CORE_BACKEND).plan;
    assert.ok(plan !== null, name);
    const request = coreRequest(files);
    assert.ok(request !== null, name);
    const syntax = syntaxOf(source);
    const derived = derive(syntax, compactAnalysis(request), [syntax]);
    assert.deepEqual(derivedStores(derived.stores), plannedStores(plan, derived.stores), name);
    const project = [{ path: "main.tease", syntax, ...derived }];
    const inputs = host === undefined ? {} : { hostValue: host() };
    const ran = runGlobals(plan, inputs);
    for (const _ of twice ? [1, 2] : [1])
      assert.deepEqual(evaluateProject(project, inputs).run, ran, name);
    assert.deepEqual(
      { status: ran.status, failure: ran.failure, said: ran.said.map(({ text }) => text) },
      { status, failure, said },
      name,
    );
  });
