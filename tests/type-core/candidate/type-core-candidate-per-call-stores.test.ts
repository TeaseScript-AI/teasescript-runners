import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { DiagnosticSeverity } from "../../../src/diagnostics.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { closing, type Expected, fault, says, stack } from "../../compiler-javascript/played.js";
import { wrongRow } from "../../compiler-javascript/waiting/played-rows.js";

// A store in a function judged per call (V30 §§11-12, accepted record r4-466 "A store per call", #7245, #4367): each
// call whose own arguments make the store one of another type gets the store's error, and a call the relation does not
// follow keeps the answer it had, but for a store of a name into a name, which gets the check its old value chooses
// where `chainCheck` admits it (#7352). Each row's answer is V30's, written before the code.

const PUT = "function put(x, y) {\n    let v = x\n    v = y\n    say v, instant\n}\n";
const RELAY = "function relay(a, b) { put(a, b) }\n";
const SPLIT = `${RELAY}function left(a, b) { relay(a, b) }\nfunction right(a, b) { relay(a, b) }\n`;
/** The store of #7352: reached only through a call that calls itself. */
const CYCLE = `${PUT}function relay(a, b, n) {\n    if n > 0 { relay(a, b, n - 1) } else { put(a, b) }\n}\n`;
/** A store a type test guards (#7414): the parameter `x` takes `y` where `y` is a whole number. */
const GUARDED = "function put(x, y) {\n    if y is integer { x = y }\n    say x, instant\n}\n";

/** Each row: what it shows, the source, the lines of the calls' `TSV041` errors (none: the script plans). */
const ROWS: readonly (readonly [string, string, readonly number[]])[] = [
  [
    "two calls that cross their kinds, the second by named arguments",
    `${PUT}put(1, "q")\nput(y: 2, x: "p")\nexit`,
    [6, 7],
  ],
  ["two callers sharing one relay", `${PUT}${SPLIT}left(1, "q")\nright("p", 2)\nexit`, [9, 10]],
  [
    "one wrong call beside two right ones",
    `${PUT}put(1, 2)\nput("p", "q")\nput(3, "r")\nexit`,
    [8],
  ],
  [
    "a left-out argument taking its default",
    'function put(y, x = 1) {\n    let v = x\n    v = y\n}\nput("q")\nput(2)\nexit',
    [5],
  ],
  ["two calls that match their kinds", `${PUT}put(1, 2)\nput("p", "q")\nexit`, []],
  ["a copy widened by its own store", `${PUT}put(1, 2.5)\nput("p", "q")\nexit`, []],
  ["a place that starts as null", `${PUT}put(null, "q")\nput(1, 2)\nexit`, []],
  [
    "a store a test before it skips",
    'function put(x, y) {\n    let v = x\n    if v is string { return }\n    v = y\n}\nput(1, 2)\nput("p", 2)\nexit',
    [],
  ],
  [
    "a store into the parameter itself, two calls that cross a list of numbers and a list of texts",
    'function put(x, y) {\n    x = y\n    say x, instant\n}\nput([1], ["q"])\nput(["p"], [2])\nexit',
    [5, 6],
  ],
  [
    "a store a type test guards, each call's value fitting where it passes the test",
    `${GUARDED}put(1, 2)\nput("p", "q")\nexit`,
    [],
  ],
  [
    "a store a type test guards, a value that passes it into text",
    `${GUARDED}put(1, 2)\nput("p", 3)\nexit`,
    [6],
  ],
  [
    "the same, beside a call whose value is no number",
    `${GUARDED}put("p", not true)\nput("q", 3)\nexit`,
    [6],
  ],
  [
    "the same, a fraction failing the test beside a whole number written as a number",
    `${GUARDED}put("p", 0.5)\nput("q", 2.0)\nexit`,
    [6],
  ],
  [
    "the same through a relay that passes on the tested value alone",
    `${GUARDED}function relay(b) { put("p", b) }\nput(1, 2)\nrelay(3)\nexit`,
    [7],
  ],
  [
    "a copy of the parameter tested, the parameter stored",
    'function put(x, y) {\n    let c = (y)\n    if c is integer { x = y }\n    say x, instant\n}\nput(1, 2)\nput("p", 3)\nexit',
    [7],
  ],
  [
    "a copy written again before its test",
    'function put(x, y) {\n    let c = y\n    c = 0.5\n    if c is integer { x = y }\n    say x, instant\n}\nput(1, 2)\nput("p", 3)\nexit',
    [],
  ],
  [
    "a tested name stored once before its test from another parameter",
    'function put(x, y, b) {\n    y = b\n    if y is integer { x = y }\n    say x, instant\n}\nput(1, 0, 2)\nput("p", 0, 3)\nexit',
    [7],
  ],
  [
    "a tested name stored twice before its test, `null` last",
    'function put(x, y, b) {\n    y = b\n    y = null\n    if y is integer { x = y }\n    say x, instant\n}\nput("p", 0, 1)\nexit',
    [],
  ],
  [
    "a tested name whose part is stored before its test",
    'function put(x, y, later) {\n    y[0] = later\n    if y is integer { x = y }\n    say x, instant\n}\nput(1, [1], 2)\nput("p", [1], 3)\nexit',
    [],
  ],
  [
    "a negated test",
    'function put(x, y) {\n    if y is not integer {\n        x = y\n    }\n}\nput("p", "q")\nput("p", 1)\nexit',
    [],
  ],
  [
    "a computed number under a test of a whole number, its value not known",
    `${GUARDED}put(1, 2)\nput("p", 1 / 2)\nexit`,
    [],
  ],
  [
    "a text test, the tested text stored into text",
    'function put(x, y) {\n    if y is string { x = y }\n    say x, instant\n}\nput("p", "q")\nexit',
    [],
  ],
  [
    "a store a return before it skips in the branch",
    'function put(x, y) {\n    if y is integer {\n        if x is string { return }\n        x = y\n    }\n}\nput(1, 2)\nput("p", 3)\nexit',
    [],
  ],
  ["two calls that match their lists", `${PUT}put([1], [2])\nput(["p"], ["q"])\nexit`, []],
  [
    "a list of a whole number and a number, a list of numbers",
    'function put(x, y) {\n    x[0] = y\n}\nput([1, 2.5], "q")\nput(["p"], "q")\nexit',
    [4],
  ],
];

function errorLines(source: string): { readonly plan: boolean; readonly lines: readonly number[] } {
  const result = compileProjectWithBackend([{ path: "main.tease", source }], {}, CORE_BACKEND);
  return {
    plan: result.plan !== null,
    lines: result.diagnostics
      .filter((d) => d.severity === DiagnosticSeverity.Error)
      .map((d) => {
        assert.equal(d.code, "TSV041", `${d.code}: ${d.message}`);
        return d.span.start.line + 1;
      })
      .sort((a, b) => a - b),
  };
}

test("a store in a function gets its error at each call whose own arguments make it wrong, and nowhere else", () => {
  const wrong: string[] = [];
  for (const [shows, source, lines] of ROWS) {
    const got = errorLines(source);
    if (JSON.stringify(got.lines) !== JSON.stringify(lines) || got.plan !== (lines.length === 0))
      wrong.push(`${shows}: errors on lines [${got.lines.join(", ")}], plan ${got.plan}`);
  }
  assert.deepEqual(wrong, []);
});

test("a store in a tested branch is judged on the work the allowance leaves, the other stores' errors standing", () => {
  // (#7414, design report 133964 point 4: `put`'s crossed calls are judged first, `gate`'s tested store on what is left)
  const gate = GUARDED.replace("put", "gate");
  const source = `${PUT}${gate}put(1, "q")\nput("p", 2)\ngate(1, 2)\ngate("ok", 3)\nexit`;
  const lines = (limit: number): readonly number[] =>
    compileProjectWithBackend(
      [{ path: "main.tease", source }],
      { typeAnalysisWorkLimit: limit },
      CORE_BACKEND,
    )
      .diagnostics.filter((d) => d.code === "TSV041")
      .map((d) => d.span.start.line + 1)
      .sort((a, b) => a - b);
  assert.deepEqual(lines(1 << 24), [10, 11, 13]);
  // (the least allowance that gives an answer: a larger one keeps it)
  const least = (has: (got: readonly number[]) => boolean): number => {
    let [low, high] = [1, 1 << 24];
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (has(lines(middle))) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  const crossed = least((got) => got.includes(10));
  const guarded = least((got) => got.includes(13));
  assert.ok(crossed < guarded, `${crossed} < ${guarded}`);
  assert.deepEqual(lines(crossed), [10, 11]);
  assert.deepEqual(lines(guarded - 1), [10, 11]);
});

test("a store the analysis already calls wrong keeps that one error, at the store", () => {
  assert.deepEqual(errorLines(`${PUT}put(1, "q")\nexit`), { plan: false, lines: [3] });
});

test("the error names the call, the two parameters and the lines, a whole number another call widens as a number", () => {
  const { diagnostics } = compileProjectWithBackend(
    [{ path: "main.tease", source: `${PUT}put(1, "q")\nput(1.5, 2)\nexit` }],
    {},
    CORE_BACKEND,
  );
  assert.deepEqual(
    diagnostics.map((d) => `${d.code} ${d.span.start.line + 1}: ${d.message}`),
    [
      "TSV041 6: In the call on line 6, 'v' holds a number from 'x' (line 2), so it cannot take text (string) from 'y' on line 3. Pass values that give 'x' and 'y' one type in 'put', or declare 'v' with a union type that allows both.",
    ],
  );
});

test("two calls that cross a list of numbers and a list of texts get their errors, which name a list by its elements", () => {
  const { plan, diagnostics } = compileProjectWithBackend(
    [{ path: "main.tease", source: `${PUT}put([1], ["q"])\nput(["p"], [2])\nexit` }],
    {},
    CORE_BACKEND,
  );
  assert.equal(plan, null);
  assert.deepEqual(
    diagnostics.map((d) => `${d.severity} ${d.code} ${d.span.start.line + 1}`),
    [`${DiagnosticSeverity.Error} TSV041 6`, `${DiagnosticSeverity.Error} TSV041 7`],
  );
  assert.equal(
    diagnostics[0]!.message,
    "In the call on line 6, 'v' holds a list of numbers from 'x' (line 2), so it cannot take a list of texts from 'y' on line 3. Pass values that give 'x' and 'y' one type in 'put', or declare 'v' with a union type that allows both.",
  );
  const part = compileProjectWithBackend(
    [
      {
        path: "main.tease",
        source:
          'function put(x, y) {\n    x[0] = y\n}\nput([[1]], ["q"])\nput([["p"]], ["q"])\nexit',
      },
    ],
    {},
    CORE_BACKEND,
  );
  assert.equal(part.plan, null);
  assert.deepEqual(
    part.diagnostics.map((d) => `${d.severity} ${d.code} ${d.span.start.line + 1}: ${d.message}`),
    [
      `${DiagnosticSeverity.Error} TSV041 4: In the call on line 4, 'x' holds a list of lists of numbers from 'x' (line 1), so its parts cannot take a list of texts from 'y' on line 2. Pass values that give 'y' the type of the parts of 'x' in 'put', or declare 'x' with a list of a union type that allows both.`,
    ],
  );
});

test("a store a call that calls itself reaches has the check its old value chooses, one warning, and V30's runs", async () => {
  const STOP: Expected = fault("TSR058", "store", "v = «y»");
  const WARNED = [`${DiagnosticSeverity.Warning} TSV041 3`];
  // (each row: the calls, the diagnostics, the run with `hostValue` "x" or `null` where the script has an error, at the
  // store that every call makes wrong, V30 §12)
  const rows: readonly (readonly [string, readonly string[], readonly Expected[] | null])[] = [
    ['relay(1, "q", 1)\nrelay("p", 2, 1)', [`${DiagnosticSeverity.Error} TSV041 3`], null],
    ['relay(1, 2, 1)\nrelay("p", "q", 1)', [], [...says("2", "q"), closing()]],
    [
      'relay(1, 2, 1)\nrelay(3, "q", 1)',
      WARNED,
      [
        ...says("2"),
        STOP,
        stack(["relay", 'relay(3, "q", 1)'], ["relay", "relay(a, b, n - 1)"], ["put", "put(a, b)"]),
      ],
    ],
    [
      'relay("p", hostValue, 1)\nrelay(3, hostValue, 1)',
      WARNED,
      [
        ...says("x"),
        STOP,
        stack(
          ["relay", "relay(3, hostValue, 1)"],
          ["relay", "relay(a, b, n - 1)"],
          ["put", "put(a, b)"],
        ),
      ],
    ],
    ["relay(1, 2, 1)\nrelay(3, 4, 1)", [], [...says("2", "4"), closing()]],
  ];
  const wrong: string[] = [];
  for (const [calls, said, lines] of rows) {
    const source = `${CYCLE}${calls}\nexit`;
    const { plan, diagnostics } = compileProjectWithBackend(
      [{ path: "main.tease", source }],
      { globals: ["hostValue"] },
      CORE_BACKEND,
    );
    assert.deepEqual(
      diagnostics.map((d) => `${d.severity} ${d.code} ${d.span.start.line + 1}`),
      said,
      calls,
    );
    if (lines === null) {
      assert.equal(plan, null, calls);
      continue;
    }
    assert.ok(plan !== null, calls);
    const message = await wrongRow({
      files: source,
      plan,
      fresh: { seed: 7, globals: { hostValue: "x" } },
      lines: [...lines],
      ways: ["-"],
    });
    if (message !== null) wrong.push(`${calls}: ${message}`);
  }
  assert.deepEqual(wrong, []);
});

test("a copy given what fits each call, then back the parameter that decides it, gets no warning through a call that calls itself", () => {
  const source =
    "function put(x, y) {\n    let v = x\n    v = y\n    say v, instant\n    v = x\n    say v, instant\n}\n" +
    'function relay(a, b, n) {\n    if n > 0 { relay(a, b, n - 1) } else { put(a, b) }\n}\nrelay(1, 2, 1)\nrelay("p", "q", 1)\nexit';
  const { diagnostics } = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    {},
    CORE_BACKEND,
  );
  assert.deepEqual(
    diagnostics.map((d) => `${d.severity} ${d.code} ${d.span.start.line + 1}`),
    [],
  );
});

test("a tested store fed from outside has the check its old value chooses and V30's warning, and stops only where it is wrong", async () => {
  // (#7414, ruling 134666: only where a call brings the tested value from outside data alone, and the test lets
  // through a type the place does not take)
  const compile = (calls: string) => {
    const source = `${GUARDED}${calls}\nexit`;
    const { plan, diagnostics } = compileProjectWithBackend(
      [{ path: "main.tease", source }],
      { globals: ["nextValue"] },
      CORE_BACKEND,
    );
    return { source, plan, warned: diagnostics.filter((d) => d.code === "TSV041") };
  };
  const fed = compile('put(1, nextValue)\nput("p", nextValue)');
  assert.deepEqual(
    fed.warned.map((d) => `${d.severity} ${d.span.start.line + 1}: ${d.message}`),
    [
      `${DiagnosticSeverity.Warning} 2: 'x' has the type each call gives it, a whole number (integer) or text (string) from the calls on lines 5 and 6, but 'y' may get a value the compiler cannot know, and 'is integer' lets through a type 'x' may not take. If it does, the Tease stops with an error at this line. Give 'x' the type 'y' is tested for in each call, or declare 'x' with a union type that allows both.`,
    ],
  );
  assert.ok(fed.plan !== null);
  const wrong: string[] = [];
  for (const [value, lines] of [
    [3, [...says("3"), fault("TSR058", "store", "x = «y»"), stack(["put", 'put("p", nextValue)'])]],
    ["q", [...says("1", "p"), closing()]],
  ] as const) {
    const message = await wrongRow({
      files: fed.source,
      plan: fed.plan,
      fresh: { seed: 7, globals: { nextValue: value } },
      lines: [...lines],
      ways: ["-"],
    });
    if (message !== null) wrong.push(`${value}: ${message}`);
  }
  assert.deepEqual(wrong, []);
  // (a copy of the outside value too)
  assert.deepEqual(
    compile('let h = nextValue\nput(1, h)\nput("p", h)').warned.map((d) => d.span.start.line + 1),
    [2],
  );
  // (no warning where the test lets through only what the place takes, or where no value comes from outside)
  assert.deepEqual(compile("put(1, nextValue)\nput(2, nextValue)").warned, []);
  assert.deepEqual(compile('put(1, 2)\nput("p", 2 == 2)').warned, []);
  // (nor where the store's value is not the tested one, which the test does not bound)
  const other = compileProjectWithBackend(
    [
      {
        path: "main.tease",
        source:
          "function put(x, y, z) {\n    if z is string { x = y }\n    say x, instant\n}\nput(1, 2, nextValue)\nput(3, 4, nextValue)\nexit",
      },
    ],
    { globals: ["nextValue"] },
    CORE_BACKEND,
  );
  assert.ok(other.plan !== null);
  assert.deepEqual(
    other.diagnostics.filter((d) => d.code === "TSV041"),
    [],
  );
});

test("a warning on a global helper names each call in another file by its file and line", () => {
  // (V30 §11: the warning lists the calls; a call in another file than the store is named with its path, final
  // review of #7511, 135938; both of chainCheck's warnings)
  const callsOf = (helper: string, main: string, more: string): readonly string[] =>
    compileProjectWithBackend(
      [
        { path: "main.tease", source: `${main}\ncall "more.tease"\nexit` },
        { path: "more.tease", source: `${more}\nend` },
        { path: "util.tease", source: helper },
      ],
      { globals: ["nextValue"] },
      CORE_BACKEND,
    )
      .diagnostics.filter((d) => d.code === "TSV041")
      .map((d) => /from (.+?), but/.exec(d.message)?.[1] ?? d.message);
  assert.deepEqual(callsOf(`global ${GUARDED}`, "put(4, nextValue)", 'put("red", nextValue)'), [
    "the calls on line 1 of main.tease and line 1 of more.tease",
  ]);
  assert.deepEqual(
    callsOf(
      `global ${PUT}global function relay(a, b, n) {\n if n > 0 { relay(a, b, n - 1) } else { put(a, b) }\n}\n`,
      "put(1, 2)",
      'relay("p", 2, 1)',
    ),
    ["the calls on line 1 of main.tease and line 7"],
  );
});

test("a tested store's check from outside takes only what the allowance leaves once every store is judged", () => {
  // (#7414, round 1 on #7511: the error a known call gets stands where the work for the outside check runs out)
  const source = `${GUARDED}put("o", nextValue)\nput("p", 3)\nexit`;
  const said = (limit: number): readonly string[] =>
    compileProjectWithBackend(
      [{ path: "main.tease", source }],
      { globals: ["nextValue"], typeAnalysisWorkLimit: limit },
      CORE_BACKEND,
    )
      .diagnostics.filter((d) => d.code === "TSV041")
      .map((d) => `${d.severity} ${d.span.start.line + 1}`)
      .sort();
  assert.deepEqual(said(1 << 24), [
    `${DiagnosticSeverity.Error} 6`,
    `${DiagnosticSeverity.Warning} 2`,
  ]);
  const least = (has: (got: readonly string[]) => boolean): number => {
    let [low, high] = [1, 1 << 24];
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (has(said(middle))) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  const judged = least((got) => got.includes(`${DiagnosticSeverity.Error} 6`));
  const checked = least((got) => got.includes(`${DiagnosticSeverity.Warning} 2`));
  assert.ok(judged < checked, `${judged} < ${checked}`);
  assert.deepEqual(said(checked - 1), [`${DiagnosticSeverity.Error} 6`]);
});

test("a store in a tested branch, reached through a call that calls itself, gets no check of its own", () => {
  const source =
    "function put(x, y, z) {\n    if z is integer { x = y }\n    say x, instant\n}\n" +
    'function relay(a, b, c, n) {\n    if n > 0 { relay(a, b, c, n - 1) } else { put(a, b, c) }\n}\nrelay(1, "q", "s", 1)\nexit';
  const { plan, diagnostics } = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    {},
    CORE_BACKEND,
  );
  assert.ok(plan !== null);
  assert.deepEqual(
    diagnostics.map((d) => `${d.severity} ${d.code} ${d.span.start.line + 1}`),
    [],
  );
});
