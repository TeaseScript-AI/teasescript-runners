// Author functions on the candidate route (#2667 step 4a-1).

import assert from "node:assert/strict";
import test from "node:test";

import { compileSource, compileSourceWithBackend } from "../../../src/compiler.js";
import { MODES, inMode } from "../../helpers/type-core-oracles.js";
import { coreOutcome } from "../../../src/type-inference/core/backend.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import {
  OPTIONS,
  assertRuns,
  candidate,
  sited,
} from "../../helpers/type-core/type-core-candidate-setup.js";

test("a written result needs no final return when every reachable branch returns (V30 §§17, 32)", () => {
  const split = "switch x { case is integer { return 1 } case is string { return 2 } }";
  const covered = "switch x { case is integer { return 1 } }";
  const both = 'say f(5)\nsay f("a")';
  const union = "(x: integer | string)";
  const rows: [string, string, string, string[]][] = [
    ["(x: integer)", "switch x { case is integer { return 1 } case 5 { } }", "say f(5)", ["1"]],
    [union, split, both, ["1", "2"]],
    ["(x: integer?)", `if x == null { return 0 }\n${covered}`, "say f(5)\nsay f(null)", ["1", "0"]],
    [
      union,
      `switch x {
      case is integer { switch x { case is number { return 1 } } }
      case is string { return 2 }
    }`,
      both,
      ["1", "2"],
    ],
    ["", `let x: integer | string = load("k", default: 1)\n${split}`, "say f()", ["1"]],
    [union, "if x is integer { return 1 } else if x is string { return 2 }", both, ["1", "2"]],
    [
      union,
      `if x is integer and x > 0 { return 1 }
      else if x is integer { return 2 }
      else if x is string { return 3 }`,
      `${both}\nsay f(0)`,
      ["1", "3", "2"],
    ],
    ["(x: integer)", `repeat 1 { ${covered} }`, "say f(5)", ["1"]],
    ["(x: integer)", `while x is integer { return 1 }\nreturn`, "say f(5)", ["1"]],
  ];
  for (const [parameters, body, calls, said] of rows) {
    const source = `function f${parameters}: integer {\n${body}\n}\n${calls}\nexit`;
    const result = candidate(source);
    assert.ok(result.plan, source);
    assertRuns(result.plan, source, said, [[null, null]]);
  }
});

test("a bare return, a wrong returned value and a reachable end keep their own errors", () => {
  for (const [source, fault] of [
    [
      `function f(x: integer): integer {
      switch x { case 5 { return } case is integer { return 1 } }
    }
    say f(5)`,
      "return",
    ],
    [
      `function f(x: integer): integer {
      switch x { case is integer { return 1 } case is string { return "a" } }
    }
    say f(5)`,
      '"a"',
    ],
    [
      `global g: integer? = 5
    function clear { g = null }
    function f: integer {
      if g == null { return 0 }
      clear()
      switch g { case is integer { return 1 } }
    }
    say f()`,
      "f: integer",
    ],
  ] as const) {
    const result = candidate(source + "\nexit");
    assert.equal(result.plan, null, source);
    assert.deepEqual(sited(result), [`error TSV041@${source.indexOf(fault)}`], source);
  }
});

test("a written parameter covers only values that pass its store check", () => {
  const source = `function f(x: integer): integer {
    x = hostValue
    switch x { case is integer { return 1 } }
  }
  say f(5)
  exit`;
  const start = source.indexOf("hostValue");
  const result = candidate(source);
  assert.deepEqual(sited(result), [`warning TSV041@${start}`]);
  assert.ok(result.plan);
  assertRuns(
    result.plan,
    source,
    ["1"],
    [
      [7, null],
      [2.5, `TSR058@${start}:${start + "hostValue".length}`],
    ],
  );
});

/** Whether a compile gives the unused-fallback warning (TSV062). */
const warnsUnusedFallback = (result: Parameters<typeof sited>[0]): boolean =>
  sited(result).some((entry) => entry.includes(" TSV062@"));

// V30 §18: "A value of unknown type, such as loaded data, and a value that depends on a parameter without a type get
// no warning." (#2772). Each row: the source, then whether its `otherwise` gets the warning.
const ROWS: readonly [string, string, boolean][] = [
  ["an untyped parameter", "function f(v) {\n  return v otherwise 0\n}\nsay f(1)\nexit\n", false],
  [
    "an untyped parameter through a `let`",
    "function f(v) {\n  let k = v\n  say k otherwise 0\n}\nf(1)\nexit\n",
    false,
  ],
  [
    "an untyped parameter's member",
    "function f(o) {\n  return o.n otherwise 0\n}\nsay f({n: 1})\nexit\n",
    false,
  ],
  [
    "an untyped parameter with a default (V30 §11: it has no type)",
    "function f(v = 1) {\n  return v otherwise 0\n}\nsay f()\nsay f(2)\nexit\n",
    false,
  ],
  [
    "a result that depends on an untyped parameter, at the caller",
    "function f(v) {\n  let w = v\n  return w\n}\nlet x = f(1) otherwise 0\nsay x\nexit\n",
    false,
  ],
  [
    "an element of such a result, at the caller",
    "function f(v) {\n  return [v]\n}\nlet x = f(1)[0] otherwise 0\nsay x\nexit\n",
    false,
  ],
  [
    "such a result of two calls, at the caller",
    "function f(v) {\n  let w = v\n  return w\n}\nlet x = f(1) otherwise 0\nlet y = f(2) otherwise 0\nsay x\nsay y\nexit\n",
    false,
  ],
  [
    "an untyped parameter's member, returned, at the caller",
    "function f(o) {\n  return o.n\n}\nsay f({n: 1}) otherwise 0\nexit\n",
    false,
  ],
  [
    "an untyped parameter's element, returned, at the caller",
    "function f(o) {\n  return o[0]\n}\nsay f([1]) otherwise 0\nexit\n",
    false,
  ],
  [
    "an untyped parameter's nested member, returned, at the caller",
    "function f(o) {\n  return o.a.n\n}\nsay f({a: {n: 1}}) otherwise 0\nexit\n",
    false,
  ],
  [
    "a copy's member of an untyped parameter, returned, at the caller",
    "function f(o) {\n  let c = o\n  return c.n\n}\nsay f({n: 1}) otherwise 0\nexit\n",
    false,
  ],
  [
    "an untyped parameter after a type test, one call",
    "function f(v) {\n  if v is string {\n    return 0\n  }\n  return v otherwise 1\n}\nlet n = f(2)\nsay n\nexit\n",
    false,
  ],
  [
    "an untyped parameter stored on two routes",
    "function f(v) {\n  let w = v\n  if hostValue == null {\n    w = v\n  }\n  say w otherwise 0\n}\nf(1)\nexit\n",
    false,
  ],
  [
    "an untyped parameter's elements, visited",
    "function f(v) {\n  for x in v {\n    say x otherwise 0\n  }\n}\nf([1])\nexit\n",
    false,
  ],
  [
    "an untyped parameter's element beside a known one read first",
    "function f(v) {\n  let b = [1]\n  let a = [v]\n  say b[0]\n  say a[0] otherwise 0\n}\nf(1)\nexit\n",
    false,
  ],
  [
    "an untyped parameter stored in a loop after a known value",
    "function f(v) {\n  let w = 1\n  while hostValue == null {\n    say w otherwise 0\n    w = v\n  }\n}\nf(1)\nexit\n",
    false,
  ],
  [
    "an untyped parameter narrowed in a loop that stores into it",
    'function f(v) {\n  while hostValue == null {\n    v = "a"\n    if v != null {\n      if hostValue == null {\n        v = "b"\n      }\n      say v otherwise "z"\n    }\n    break\n  }\n}\nf(null)\nexit\n',
    false,
  ],
  [
    "a typed parameter narrowed in a loop that stores into it",
    'function f(v: string?) {\n  while hostValue == null {\n    v = "a"\n    if v != null {\n      if hostValue == null {\n        v = "b"\n      }\n      say v otherwise "z"\n    }\n    break\n  }\n}\nf(null)\nexit\n',
    true,
  ],
  [
    "a returned object's member beside an untyped parameter's, at the caller",
    "function f(o) {\n  return {n: o, k: 1}\n}\nsay f(1).k otherwise 0\nexit\n",
    true,
  ],
  [
    "a returned object's member that reads no parameter, at the caller",
    "function f(o) {\n  return {n: 1}\n}\nsay f(1).n otherwise 0\nexit\n",
    true,
  ],
  [
    "a typed parameter",
    "function f(v: integer) {\n  return v otherwise 0\n}\nsay f(1)\nexit\n",
    true,
  ],
  [
    "a typed parameter, shown",
    "function f(v: integer) {\n  say v otherwise 0\n}\nf(1)\nexit\n",
    true,
  ],
  [
    "a typed result, at the caller",
    "function f: integer {\n  return 1\n}\nlet x = f() otherwise 0\nsay x\nexit\n",
    true,
  ],
  [
    "an untyped result that reads no parameter, at the caller",
    "function f {\n  return 1\n}\nlet x = f() otherwise 0\nsay x\nexit\n",
    true,
  ],
  [
    "a `let` beside an untyped parameter",
    "function f(v) {\n  let k = 1\n  say k otherwise 0\n  say v\n}\nf(1)\nexit\n",
    true,
  ],
];

for (const [name, source, warns] of ROWS)
  test(`the unused-fallback warning on the candidate route: ${name}`, () => {
    for (const mode of MODES)
      assert.equal(
        warnsUnusedFallback(inMode(mode, () => candidate(source))),
        warns,
        `${name} in ${JSON.stringify(mode)}`,
      );
  });

// The research route (`coreOutcome(request, "past")`, past the syntax table), which every measurement of the converted
// scripts runs through: an operator's result that reads an untyped parameter depends on it too (`computedMarks`).
const RESEARCH = {
  name: "core" as const,
  analyze: (request: Parameters<typeof coreOutcome>[0]) => coreOutcome(request, "past"),
};
test("the unused-fallback warning on the research route: an operator's result that reads an untyped parameter", () => {
  const source = "function f(v) {\n  return (v + 1) otherwise 0\n}\nsay f(1)\nexit\n";
  for (const mode of MODES)
    assert.equal(
      warnsUnusedFallback(inMode(mode, () => compileSourceWithBackend(source, OPTIONS, RESEARCH))),
      false,
      JSON.stringify(mode),
    );
  assert.equal(warnsUnusedFallback(compileSource(source, OPTIONS)), false);
});

// a dead call binds nothing, but its argument for a written parameter is that parameter's (the binding's
// `dead argument`), so the call is no store into a place without a written type
test("a dead call's argument of host data for a written parameter plans", () => {
  const source = "function take(count: integer) {\n  say count\n}\nexit\ntake(hostValue)\n";
  assert.notEqual(candidate(source).plan, null);
  // (and only as one: `storePlace`, which asks for an argument's place, finds none in code no run reaches)
  const answers = analyseCore(coreRequest([{ path: "main.tease", source }])!);
  const at = source.lastIndexOf("hostValue");
  const site = { file: 0, start: at, end: at + "hostValue".length };
  assert.equal(answers.transferPlace(site, "argument"), null);
});

// (V30 §11: inside each call's use of the body the parameter follows §12 for that call's argument, so its property holds
// what the call gave it; a `null` from outside goes in, V30 §12)
test("a store below an untyped parameter is checked against what its call gave, through properties, elements and parentheses", () => {
  for (const [target, argument] of [
    ["p.n", "{n: 1}"],
    ["p.a.n", "{a: {n: 1}}"],
    ["p[0].n", "[{n: 1}]"],
    ["(p).n", "{n: 1}"],
    ["(p).a.n", "{a: {n: 1}}"],
  ]) {
    const source = `function f(p) {\n  ${target} = hostValue\n  say "a"\n}\nf(${argument})\nexit\n`;
    const at = source.indexOf("hostValue");
    const stop = `TSR058@${at}:${at + "hostValue".length}`;
    for (const mode of MODES) {
      const result = inMode(mode, () => candidate(source));
      assert.deepEqual(sited(result), [`warning TSV041@${at}`], target);
      assertRuns(
        result.plan!,
        `${target} in ${JSON.stringify(mode)}`,
        ["a"],
        [
          [2, null],
          [2.5, stop],
          ["x", stop],
          [null, null],
        ],
      );
    }
  }
});
