import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { DiagnosticSeverity } from "../../../src/diagnostics.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import {
  closing,
  type Expected,
  type Files,
  fault,
  says,
  stack,
  waited,
} from "../../compiler-javascript/played.js";
import { wrongRow } from "../../compiler-javascript/waiting/played-rows.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { chargesBySite } from "../../helpers/type-core/type-core-charges.js";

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
  // (one answer to which stores and calls count, the shared stores' own: `Arrivals.prover`, #7944)
  [
    "a store after an arm that rejoins, in the arms a literal and a switch choose, a loop that surely runs and a dead store, ending in an exit",
    'function put(x, y) {\n    let v = x\n    let on = true\n    if y == y { say "on", instant }\n    if true {\n        if on { repeat 2 { v = y } }\n    }\n    if false { y = 3 }\n    say v, instant\n    exit\n}\nput(1, "q")\nput("p", 2)\nexit',
    [12, 13],
  ],
  [
    "the same through a relay whose call stands after an arm that rejoins",
    `${PUT}function relay(a, b) {\n    if a == a { say "on", instant }\n    put(a, b)\n}\nrelay(1, "q")\nrelay("p", 2)\nput(3, 4)\nif false { put("p", 5) }\nexit`,
    [10, 11],
  ],
  [
    "a store after an arm that may return",
    'function put(x, y) {\n    let v = x\n    if v is string { return }\n    if y == y { v = y }\n}\nput(1, 2)\nput("p", 2)\nexit',
    [],
  ],
  // (an expression that neither calls nor asks cannot leave the function before the store, #7978)
  [
    "a store after a list, a type test, a property read, a hidden image, a save and a load",
    'function put(x, y) {\n    let xs = [1, 2]\n    let whole = x is integer\n    let size = xs.length\n    hideImage\n    save 3 as "n"\n    let old = load("n", default: 0)\n    let v = x\n    v = y\n    say v, instant\n}\nput(1, "q")\nput("p", 2)\nexit',
    [12, 13],
  ],
  // (a place that starts as `null` takes its first store's type, V30 §12, #7978)
  [
    "a local that starts as null, stored into twice",
    'function put(y, z) {\n    let v = null\n    v = y\n    v = z\n    say v, instant\n}\nput("a", 1)\nput("a", "b")\nput(null, 1)\nexit',
    [7],
  ],
  [
    "a parameter whose argument is null, stored into twice",
    'function put(x, y, z) {\n    x = y\n    x = z\n    say x, instant\n}\nput(null, "a", 1)\nput(null, 1, "a")\nput(null, 1, 2)\nexit',
    [6, 7],
  ],
  [
    "a local that starts as null in one call and as text in another, where one of two stores is wrong",
    'function put(x, y, z) {\n    let v = x\n    v = y\n    v = z\n}\nput(null, 1, 2)\nput("a", 3, "b")\nexit',
    [7],
  ],
  // (a function's block is its own code, whose store the per-call answers of the function do not hold, #7958)
  [
    "a store in a timer's block, the function called once",
    'let kept = 1\nfunction put(x) {\n    timer async hidden 1 ms {\n        kept = x\n    }\n}\nput("q")\nwait 5 ms\nexit',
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
  // (each row: the calls, the diagnostics, the run)
  const rows: readonly (readonly [string, readonly string[], readonly Expected[]])[] = [
    [
      'relay(1, "q", 1)\nrelay("p", 2, 1)',
      WARNED,
      [
        STOP,
        stack(["relay", 'relay(1, "q", 1)'], ["relay", "relay(a, b, n - 1)"], ["put", "put(a, b)"]),
      ],
    ],
    ['relay(1, 2, 1)\nrelay("p", "q", 1)', WARNED, [...says("2", "q"), closing()]],
    [
      'relay(1, 2, 1)\nrelay(3, "q", 1)',
      WARNED,
      [
        ...says("2"),
        STOP,
        stack(["relay", 'relay(3, "q", 1)'], ["relay", "relay(a, b, n - 1)"], ["put", "put(a, b)"]),
      ],
    ],
    ["relay(1, 2, 1)\nrelay(3, 4, 1)", [], [...says("2", "4"), closing()]],
  ];
  const wrong: string[] = [];
  for (const [calls, said, lines] of rows) {
    const source = `${CYCLE}${calls}\nexit`;
    const { plan, diagnostics } = compileProjectWithBackend(
      [{ path: "main.tease", source }],
      {},
      CORE_BACKEND,
    );
    assert.deepEqual(
      diagnostics.map((d) => `${d.severity} ${d.code} ${d.span.start.line + 1}`),
      said,
      calls,
    );
    assert.ok(plan !== null, calls);
    const message = await wrongRow({ files: source, plan, lines: [...lines], ways: ["-"] });
    if (message !== null) wrong.push(`${calls}: ${message}`);
  }
  assert.deepEqual(wrong, []);
});

test("a copy given back the parameter that decides it gets no check of its own through a call that calls itself", () => {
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
    [`${DiagnosticSeverity.Warning} TSV041 3`],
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
    ["the calls on line 7 and line 1 of main.tease"],
  );
});

test("the calls of a function whose stores each get a check are ordered once: a store more costs a unit a call it names (#7643)", () => {
  // (ordered per store, 900 such stores and 2,600 calls passed the default work limit, round 1 of #8606)
  const work = (stores: number, calls: number): number => {
    const source = `function put(x, y) {\n if y is integer {\n${"  x = y\n  say x, instant\n".repeat(stores)} }\n}\n${Array.from({ length: calls }, (_, i) => `put(${i % 2 === 0 ? i : `"p${i}"`}, nextValue)\n`).join("")}exit\n`;
    const { result, bySite } = chargesBySite("arrivals", () =>
      compileProjectWithBackend(
        [{ path: "main.tease", source }],
        { globals: ["nextValue"] },
        CORE_BACKEND,
      ),
    );
    assert.equal(result.diagnostics.length, stores);
    return [...bySite.values()].reduce((sum, units) => sum + units, 0);
  };
  const [few, many] = [32, 128].map((calls) => work(16, calls) - work(8, calls));
  assert.equal((many! - few!) / (8 * 96), 1);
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

// A shared place's store fed through a parameter without a written type (#7509, r4-541, ADR 0021 rule 1.5): the check
// at the store where a call brings outside data, one warning there listing the calls, V30's error at the later of two
// known calls of different families. Each answer is V30's, written before the code.

const KEEP = "global score = null\nfunction keep(x) {\n    score = x\n}\n";

/** The script's plan and its diagnostics by code and line, `h` a host global. */
function shared(source: string) {
  const { plan, diagnostics } = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: ["h"] },
    CORE_BACKEND,
  );
  return {
    source,
    plan,
    diagnostics,
    codes: diagnostics.map((d) => `${d.severity} ${d.code} ${d.span.start.line + 1}`),
  };
}

/** Each run of `compiled` that differs from its lines or from `score`'s and `others`' values at its end, by `h`'s value. */
async function wrongRuns(
  compiled: ReturnType<typeof shared>,
  runs: readonly (readonly [
    number | string | null,
    unknown,
    readonly Expected[],
    Readonly<Record<string, unknown>>?,
  ])[],
): Promise<string[]> {
  assert.ok(compiled.plan !== null);
  const wrong: string[] = [];
  for (const [value, score, lines, others = {}] of runs) {
    const message = await wrongRow({
      files: compiled.source,
      plan: compiled.plan,
      fresh: { seed: 7, globals: { h: value } },
      stores: { globals: { h: value, score, ...others } },
      lines: [...lines],
      ways: ["-"],
    });
    if (message !== null) wrong.push(`${String(value)}: ${message}`);
  }
  return wrong;
}

test("a shared place a helper stores an outside value into is checked at the store, with one warning that lists the call", async () => {
  const fed = shared(`${KEEP}keep(-1)\nkeep(h)\nsay score, instant\nexit`);
  assert.deepEqual(fed.codes, [`${DiagnosticSeverity.Warning} TSV041 3`]);
  assert.match(fed.diagnostics[0]!.message, /^'score' holds .* 'x' gets a value .* from line 6\./);
  assert.deepEqual(
    await wrongRuns(fed, [
      [3, 3, [...says("3"), closing()]],
      ["red", -1, [fault("TSR058", "store", "score = «x»"), stack(["keep", "keep(h)"])]],
      [2.5, -1, [fault("TSR058", "store", "score = «x»"), stack(["keep", "keep(h)"])]],
    ]),
    [],
  );
});

test("two known calls of different families into a shared place give the error at the call that disagrees with the earliest store", () => {
  const wrong = shared(`${KEEP}keep(1)\nkeep("red")\nsay score, instant\nexit`);
  assert.equal(wrong.plan, null);
  assert.deepEqual(wrong.codes, [`${DiagnosticSeverity.Error} TSV041 6`]);
  // (two helpers store into one place, which is decided once)
  const helpers = shared(
    `global score = null\nfunction keep(x) { score = x }\nfunction put(y) { score = y }\nkeep(1)\nkeep(h)\nput("ok")\nput(h)\nsay score, instant\nexit`,
  );
  assert.equal(helpers.plan, null);
  assert.ok(helpers.codes.includes(`${DiagnosticSeverity.Error} TSV041 6`));
  // (the earliest store in source order decides, not the earliest call: V30 §12)
  const later = shared(
    'global score = null\nput(1)\nput(h)\nkeep("red")\nkeep(h)\nfunction keep(x) { score = x }\nfunction put(y) { score = y }\nexit',
  );
  assert.deepEqual(
    later.codes.filter((code) => code.startsWith(`${DiagnosticSeverity.Error} `)),
    [`${DiagnosticSeverity.Error} TSV041 2`],
  );
});

test("a call that leaves out an argument whose default may exit gives the store after it a check, not an error", async () => {
  const put = (given: string, returned = "quit()") =>
    shared(
      `global score = null\nglobal mode = 0\nfunction quit {\n    if mode == 1 { exit }\n    return 1\n}\nfunction noop(x = ${returned}) {\n    say "ran", instant\n}\nfunction put(p) {\n    noop(${given})\n    score = p\n}\nput(1)\nmode = 1\nput("a")\nexit`,
    );
  // (a default that calls nothing cannot leave: the error stays)
  assert.deepEqual(put("", "[1]").codes, [`${DiagnosticSeverity.Error} TSV041 16`]);
  const left = put("");
  assert.deepEqual(left.codes, [`${DiagnosticSeverity.Warning} TSV041 12`]);
  const exits: Expected = { kind: "exit", file: "main.tease", at: () => "exit 71-75" };
  assert.deepEqual(await wrongRuns(left, [[4, 1, [...says("ran"), exits], { mode: 1 }]]), []);
  // (the same default on the road to the store)
  const road = shared(
    'global score = null\nfunction quit { exit }\nfunction noop(x = quit()) { say x, instant }\nfunction put(p) { score = p }\nfunction relay(p) {\n    noop()\n    put(p)\n}\nput(1)\nrelay("a")\nexit',
  );
  assert.deepEqual(road.codes, [`${DiagnosticSeverity.Warning} TSV041 4`]);
  assert.deepEqual(put("2").codes, [`${DiagnosticSeverity.Error} TSV041 16`]);
});

test("a store or a call the script can wait before gets its check, not an error, where a block may end the script there", async () => {
  // (V30 §27: the timer ends the session in `update`'s wait, so the second call never reaches its store)
  const source =
    'global score = 0\nfunction update(a, b) {\n    let v = a\n    if true { wait 5 ms }\n    v = b\n}\nupdate(3, 4)\ntimer async hidden 1 ms { exit }\nupdate("closed", 7)\nexit';
  const ended = shared(source);
  assert.deepEqual(ended.codes, [`${DiagnosticSeverity.Warning} TSV041 5`]);
  const at = source.indexOf("exit }");
  const exits: Expected = { kind: "exit", file: "main.tease", at: () => `exit ${at}-${at + 4}` };
  const waiting = (deadline: number, call: string): readonly Expected[] => {
    const [request, observed] = waited(deadline);
    return [request, stack(["update", call]), observed];
  };
  const [, , first] = waited(5);
  const before = [...waiting(5, "update(3, 4)"), first];
  const second = waiting(10, 'update("closed", 7)');
  const timer = [
    'request timer timer(roundDurationMs=1 display="hidden")',
    ...second,
    "completed timer finished",
  ];
  assert.deepEqual(await wrongRuns(ended, [[4, 0, [...before, ...timer, exits, "stack"]]]), []);
  // (without a block nothing ends a wait, and the error stays: ruling 158644 on #8042)
  const error = (line: number) => [`${DiagnosticSeverity.Error} TSV041 ${line}`];
  const warned = (line: number) => [`${DiagnosticSeverity.Warning} TSV041 ${line}`];
  const rows: readonly (readonly [string, number, readonly string[] | "plans"])[] = [
    [
      'global score = null\nfunction keep(x) {\n    say "on"\n    score = x\n}\nkeep(1)\nkeep("q")\n',
      7,
      warned(4),
    ],
    [
      'function put(x, y) {\n    if y is integer {\n        wait 1 ms\n        x = y\n    }\n}\nput(1, 2)\nput("p", 3)\n',
      8,
      warned(4),
    ],
    [
      `${PUT}function relay(a, b) {\n    repeat 1 { wait 1 ms }\n    put(a, b)\n}\nput(1, 2)\nrelay("p", 3)\n`,
      11,
      warned(3),
    ],
    [
      'global score = null\nfunction keep(x) { score = x }\nkeep(1)\nfunction inner { keep("q") }\nfunction outer {\n    wait 1 ms\n    inner()\n}\nouter()\n',
      4,
      warned(2),
    ],
    // (a store the chosen check does not take keeps its error, never silent)
    [
      'function put(x, y) {\n    wait 1 ms\n    x[0] = y\n}\nput([1], 2)\nput(["p"], 3)\n',
      6,
      error(6),
    ],
    [
      'function put(x, y) {\n    let v = x\n    wait 1 ms\n    v = y\n}\nput([1], [2])\nput(["p"], [3])\n',
      7,
      error(7),
    ],
    [
      'function same(v) { return v }\nfunction put(x, y) {\n    let v = x\n    wait 1 ms\n    v = same(y)\n}\nput(1, 2)\nput("p", 3)\n',
      8,
      error(8),
    ],
    // (after a list no error stood that could be kept, so the script plays, #7978)
    [
      'function put(x, y) {\n    if y is integer {\n        let tags = ["one"]\n        wait 1 ms\n        x[0] = y\n    }\n}\nput([1], 2)\nput(["p"], 3)\n',
      9,
      "plans",
    ],
  ];
  for (const [script, line, beside] of rows) {
    assert.deepEqual(shared(`${script}exit`).codes, error(line), script);
    const blocked = shared(`${script}showPermanentButton "Stop" { exit }\nexit`);
    if (beside === "plans") assert.ok(blocked.plan !== null, script);
    else assert.deepEqual(blocked.codes, beside);
  }
  // (`hideImage` ends the running video, whose block may end the script before the store, #7978)
  assert.deepEqual(
    shared(
      'function put(x, y) {\n    hideImage\n    x = y\n}\nput(1, 2)\nplayVideo async "a.mp4" { exit }\nput("p", 3)\nexit',
    ).codes,
    warned(3),
  );
  // (beside a store the chosen check answers, the base gives such a store no error: ruling 159390)
  assert.deepEqual(
    shared(
      'function put(x, y) {\n    wait 1 ms\n    x[0] = y\n}\nput([1], 2)\nput(["p"], 3)\nfunction pack(old, fresh) {\n    old = fresh\n}\npack(3, h)\npack("r", h)\nshowPermanentButton "Stop" { exit }\nexit',
    ).codes,
    warned(8),
  );
  // (calls that all agree keep their answer, no warning)
  assert.deepEqual(
    shared(
      `${PUT}function relay(a, b) {\n    wait 1 ms\n    put(a, b)\n}\nrelay(1, 2)\nrelay("p", "q")\nexit`,
    ).codes,
    [],
  );
});

test("a global with a default is no switch: the arm its start value would choose gives no error", async () => {
  const off = shared(
    'global score = false, default: true\nfunction update(a, b) {\n    let v = a\n    if score { v = b }\n}\nupdate(3, 4)\nupdate("closed", 7)\nexit',
  );
  assert.deepEqual(off.codes, []);
  assert.deepEqual(await wrongRuns(off, [[4, false, [closing()]]]), []);
});

test("outside data holds no right call to another call's kind where null may stand", async () => {
  // (V30 §12: a stored `null` makes the variable optional, which the check its old value chooses has no answer for)
  const cleared = shared(
    'global score = 0\nfunction put(x, y) {\n    let v = x\n    v = null\n    v = y\n    say v == null, instant\n}\nput("t", "u")\nput(1, h)\nexit',
  );
  assert.deepEqual(await wrongRuns(cleared, [[4, 0, [...says("false", "false"), closing()]]]), []);
  // (V30 §11: one warning at the store, whose check stands already)
  const twice = shared(
    `global score = 0\nfunction put(x, y) {\n    let v = x\n    v = y\n    v = 2.5\n}\nput(1, 2)\nput(3, h)\nexit`,
  );
  assert.equal(
    twice.codes.filter((code) => code === `${DiagnosticSeverity.Warning} TSV041 4`).length,
    1,
  );
});

test("a call that cannot run leaves the calls that are right without a warning", () => {
  const dead = shared(`${PUT}put(1, 2)\nput("p", "q")\nif false { put("p", 5) }\nexit`);
  assert.deepEqual(
    dead.codes.filter((code) => code.includes("TSV041")),
    [],
  );
});

test("one call's wrong values at two stores that start at one position of two files are two errors", () => {
  // (names of one length, so that both stores start at one position)
  const helper = (name: "first" | "other") =>
    `global function ${name}(x, y) {\n    let v = x\n    v = y\n    say v, instant\n}\nend`;
  const files = compileProjectWithBackend(
    [
      {
        path: "main.tease",
        source:
          'call "a.tease"\ncall "b.tease"\nfunction go(x, y) {\n    first(x, y)\n    other(x, y)\n}\ngo(1, "q")\ngo("p", "q")\nexit',
      },
      { path: "a.tease", source: helper("first") },
      { path: "b.tease", source: helper("other") },
    ],
    {},
    CORE_BACKEND,
  );
  assert.equal(files.diagnostics.filter((d) => d.code === "TSV041").length, 2);
});

test("a store or a change of a list at one property leaves the error and the check at another", () => {
  const keep = (last: string, b = "null") =>
    shared(
      `global s = {a: null, b: ${b}}\nfunction keep(v) {\n    s.a = v\n}\nkeep(1)\nkeep("red")\nkeep(h)\n${last}\nexit`,
    ).codes.filter((code) => code.startsWith(`${DiagnosticSeverity.Error} `));
  assert.deepEqual(keep("s.b = [1, 2]"), [`${DiagnosticSeverity.Error} TSV041 6`]);
  assert.deepEqual(keep('s.b.add("key")', "[]"), [`${DiagnosticSeverity.Error} TSV041 6`]);
  // (the check names the part it guards)
  const part = shared(
    "global s = {a: null, b: null}\nfunction keep(v) {\n    s.a = v\n}\nkeep(1)\nkeep(h)\ns.b = [1, 2]\nexit",
  );
  assert.ok(part.plan !== null);
  assert.deepEqual(
    planCheckList(part.plan).map(({ line, place }) => `${line} ${place}`),
    ["3 's.a'"],
  );
});

test("a property that another store widens to a number still takes a fraction from outside", async () => {
  const holds = { kind: "object", properties: [{ name: "a", value: 2.5 }] };
  for (const widens of ["score.a += 0.5", "score = {a: score.a + 0.5}"])
    assert.deepEqual(
      await wrongRuns(
        shared(
          `global score = {a: null}\nfunction keep(v) { score.a = v }\nkeep(1)\n${widens}\nkeep(h)\nsay score.a, instant\nexit`,
        ),
        [[2.5, holds, [...says("2.5"), closing()]]],
      ),
      [],
      widens,
    );
});

test("where the first store of a place that starts as null may not run, no error says that a later one decided its type", () => {
  const { diagnostics } = shared(
    'function put(y, z) {\n    let v = null\n    if y is string { v = 1 }\n    v = y\n    v = z\n    say v, instant\n}\nput("a", 1)\nput("a", "b")\nexit',
  );
  const blamed = diagnostics.filter(({ message }) =>
    /'v' holds .* from 'y' \(line 4\)/.test(message),
  );
  assert.deepEqual(blamed, []);
});

test("a parameter in parentheses stored through a call that calls itself has the check its old value chooses", () => {
  const grouped = shared(
    'function put(x, y) {\n    x = (y)\n    say x, instant\n}\nfunction go(a, b, n) {\n    if n > 0 { go(a, b, n - 1) } else { put(a, b) }\n}\ngo(1, "q", 1)\ngo("p", 2, 1)\nexit',
  );
  assert.deepEqual(grouped.codes, [`${DiagnosticSeverity.Warning} TSV041 2`]);
  assert.ok(grouped.plan !== null);
});

test("outside data into a function's own variable is checked where the store stands", async () => {
  const stop = (text: string, call: string) => [
    fault("TSR058", "store", text),
    stack(["put", call]),
  ];
  const fed = shared(`global score = 0\n${PUT}put("p", "q")\nput(1, h)\nexit`);
  assert.ok(fed.codes.includes(`${DiagnosticSeverity.Warning} TSV041 4`));
  assert.deepEqual(
    await wrongRuns(fed, [
      [3, 0, [...says("q"), ...says("3"), closing()]],
      ["red", 0, [...says("q"), ...stop("v = «y»", "put(1, h)")]],
      [2.5, 0, [...says("q"), ...stop("v = «y»", "put(1, h)")]],
    ]),
    [],
  );
  // (a `number` that holds a whole value proves no family: no check that would stop its fraction, 143408)
  const number = shared(
    `global score = 0\n${PUT}put("p", "q")\nlet n: number = 2\nif n is number { put(n, h) }\nexit`,
  );
  assert.ok(!number.codes.includes(`${DiagnosticSeverity.Warning} TSV041 4`));
});

test("outside data stored through a helper that hands back its argument plays, with the check of the place's written type", async () => {
  const put = (place: string, stored: string) =>
    shared(
      `global score = 0\nfunction same(v) { return v }\nfunction put(x, y) {\n    let ${place} = x\n    v = ${stored}\n    say v, instant\n}\nput(1, 2)\nput(3, h)\nexit`,
    );
  const plays = [4, 0, [...says("2", "4"), closing()]] as const;
  const compiled = put("v", "same(y)");
  const grouped = put("v", "(same((y)))");
  for (const { codes } of [compiled, grouped])
    assert.deepEqual(codes, [`${DiagnosticSeverity.Warning} TSV078 9`]);
  assert.ok(grouped.plan !== null);
  assert.deepEqual(await wrongRuns(compiled, [plays]), []);
  const written = put("v: integer", "same(y)");
  assert.deepEqual(written.codes, [`${DiagnosticSeverity.Warning} TSV041 5`]);
  const stop = [fault("TSR058", "store", "v = «same(y)»"), stack(["put", "put(3, h)"])];
  assert.deepEqual(await wrongRuns(written, [plays, ["red", 0, [...says("2"), ...stop]]]), []);
});

test("the check takes a number where another writer's parameter can hold one, and null only where a road stores it", async () => {
  // (a default of 0.5 makes `y` a number, so `score` is one, ADR 0021 rules 1.2 and 1.5)
  const widened = shared(
    `${KEEP}function keep2(y = 0.5) {\n    score = y\n}\nkeep(1)\nkeep(h)\nkeep2(h)\nsay score, instant\nexit`,
  );
  assert.deepEqual(await wrongRuns(widened, [[2.5, 2.5, [...says("2.5"), closing()]]]), []);
  // (a number reaches the store through two helpers whatever order they are declared in: each summary waits for both,
  // though the relay also stores into another place)
  for (const helpers of [
    "function send(z) {\n    keep(z)\n    relay(z)\n}\nfunction relay(y) {\n    spare = y\n    keep(y)\n}\n",
    "function relay(y) {\n    spare = y\n    keep(y)\n}\nfunction send(z) {\n    keep(z)\n    relay(z)\n}\n",
  ]) {
    const crossed = shared(
      `${KEEP}global spare = null\n${helpers}relay(1)\nrelay(h)\nsend(2.5)\nsay score, instant\nexit`,
    );
    assert.ok(crossed.codes.includes(`${DiagnosticSeverity.Warning} TSV041 3`));
    assert.deepEqual(
      await wrongRuns(crossed, [[3, 2.5, [...says("2.5"), closing()], { spare: 2.5 }]]),
      [],
    );
  }
  // (a default that is another parameter has no single fact, so the place keeps the base's answer and 2.5 runs)
  const defaulted = shared(
    "global score = null\nfunction keep(z, x = z) { score = x }\nkeep(2.5, 1)\nkeep(2.5, h)\nsay score, instant\nexit",
  );
  assert.deepEqual(await wrongRuns(defaulted, [[2.5, 2.5, [...says("2.5"), closing()]]]), []);
  // (a `number` that holds a whole value stays one: a copy under `is number`, V30 §13, and the result of a function
  // another call gives a fraction, V30 §11, so 2.5 runs)
  for (const calls of [
    "let v: number = 2\nif v is number {\n    let copy = v\n    keep(copy)\n}",
    "function same(v) { return v }\nkeep(same(2))\nlet other = same(0.5)",
  ])
    assert.deepEqual(
      await wrongRuns(shared(`${KEEP}${calls}\nkeep(h)\nsay score, instant\nexit`), [
        [2.5, 2.5, [...says("2.5"), closing()]],
      ]),
      [],
    );
  // (a relay's default that no call uses stores no `null`; a `null` argument does)
  const cell = (calls: string) =>
    shared(
      `global score = []\nfunction keep(x) { score = [x] }\nfunction relay(y = null) { keep(y) }\n${calls}\nsay score[0], instant\nexit`,
    );
  assert.deepEqual(
    await wrongRuns(cell("keep(1)\nrelay(h)"), [
      [
        null,
        { kind: "list", items: [1] },
        [
          fault("TSR058", "store", "score = «[x]»"),
          stack(["relay", "relay(h)"], ["keep", "keep(y)"]),
        ],
      ],
    ]),
    [],
  );
  assert.deepEqual(
    await wrongRuns(cell("keep(1)\nkeep(null)\nrelay(h)"), [
      [null, { kind: "list", items: [null] }, [...says("null"), closing()]],
    ]),
    [],
  );
});

test("a call that cannot run decides nothing, and a gap in the inventory's rows keeps the base's answer", async () => {
  // (ADR 0021 as the owner decided on #7542: a dead `2.5` neither widens the check nor makes it incomplete)
  const dead = shared(
    `${KEEP}function keep2(y) {\n    score = y\n}\nkeep(1)\nkeep(h)\nsay score, instant\nexit\nkeep2(2.5)\nkeep("red")`,
  );
  assert.deepEqual(
    dead.codes.filter((code) => !code.endsWith("TSV065 12")),
    [`${DiagnosticSeverity.Warning} TSV041 3`],
  );
  assert.deepEqual(
    await wrongRuns(dead, [
      [2.5, 1, [fault("TSR058", "store", "score = «x»"), stack(["keep", "keep(h)"])]],
    ]),
    [],
  );
  // (a call that never returns is entered: its `2.5` runs and widens the check)
  const exits = shared(
    `${KEEP}function finish(v) {\n    keep(v)\n    say score, instant\n    exit\n}\nkeep(1)\nkeep(h)\nfinish(2.5)\nexit`,
  );
  const finishes: Expected = {
    kind: "exit",
    file: "main.tease",
    at: (files: Files) => {
      const at = files["main.tease"]!.indexOf("exit");
      return `exit ${at}-${at + 4}`;
    },
  };
  assert.deepEqual(exits.codes, [`${DiagnosticSeverity.Warning} TSV041 3`]);
  assert.deepEqual(
    await wrongRuns(exits, [
      [3, 2.5, [...says("2.5"), finishes]],
      ["red", 1, [fault("TSR058", "store", "score = «x»"), stack(["keep", "keep(h)"])]],
    ]),
    [],
  );
  // (a call or a store under a test of another value, by name or of a part, #7414's joint request: no error, no check)
  for (const [guard, skip, pass] of [
    ["y is integer", '"skip"', "1"],
    ["y.s is integer", '{s: "skip"}', "{s: 1}"],
  ] as const) {
    for (const helpers of [
      `${KEEP}function send(x, y) { if ${guard} { keep(x) } }\n`,
      `global score = null\nfunction send(x, y) { if ${guard} { score = x } }\n`,
    ]) {
      const joint = shared(
        `${helpers}send(1, ${skip})\nsend("ok", ${pass})\nsay score, instant\nexit`,
      );
      assert.ok(joint.plan !== null, guard);
      assert.deepEqual(
        joint.diagnostics.filter((d) => d.code === "TSV041"),
        [],
        guard,
      );
    }
    // (a fixed value under the test, in a call that skips it: the script is valid and runs)
    const fixed = shared(
      `${KEEP}function send(x, y) { if ${guard} { keep(1) } }\nsend(1, ${skip})\nkeep("ok")\nkeep(h)\nsay score, instant\nexit`,
    );
    assert.deepEqual(
      await wrongRuns(fixed, [["green", "green", [...says("green"), closing()]]]),
      [],
      guard,
    );
  }
  // (a call in a timer's handler that a skipped test registers proves nothing, so the valid script plans)
  const handler = shared(
    `${KEEP}function send(z, y) { if y is integer { timer(duration: 1 ms, async: true) { keep(1) } } }\nsend(1, "skip")\nwait 4 ms\nkeep("ok")\nkeep(h)\nsay score, instant\nexit`,
  );
  assert.ok(handler.plan !== null);
  assert.deepEqual(
    handler.diagnostics.filter((d) => d.severity === DiagnosticSeverity.Error),
    [],
  );
});

test("an argument's TSV078 stays where another read of the parameter, or of the parameter it fills, is no checked store", () => {
  const read = shared(
    "global score = null\nfunction keep(x) {\n    say x, instant\n    score = x\n}\nkeep(1)\nkeep(h)\nexit",
  );
  assert.deepEqual(read.codes, [
    `${DiagnosticSeverity.Warning} TSV041 4`,
    `${DiagnosticSeverity.Warning} TSV078 7`,
  ]);
  const relayed = shared(
    "global score = null\nfunction keep(x, y) {\n    score = x\n    say y, instant\n}\nfunction send(z) { keep(z, z) }\nsend(1)\nsend(h)\nexit",
  );
  assert.deepEqual(relayed.codes, [
    `${DiagnosticSeverity.Warning} TSV041 3`,
    `${DiagnosticSeverity.Warning} TSV078 8`,
  ]);
});
