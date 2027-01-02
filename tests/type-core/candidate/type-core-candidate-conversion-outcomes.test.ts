// V30 §13's outcomes of a conversion of a value on the candidate route (#4960) where the kinds that reach the input
// decide: an input a kind that converts is proved to reach plans, checked as the script runs, and one whose every kind
// that reaches it, `null` included, never converts is TSV043. The sampled kinds and direct calls are
// `tests/runtime/values/conversion-outcomes.test.ts`'s.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { runGlobals } from "../../helpers/type-core-route.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const routed = (source: string) =>
  compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: ["hostValue"] },
    CORE_BACKEND,
  );

/** A row: its source, its errors as `code «site»`, and each host value's run as what it says, or the stop at the call. */
type Row = readonly [
  name: string,
  source: string,
  errors: readonly string[],
  runs: readonly (readonly [host: string | boolean | null, said: readonly string[] | "stops"])[],
];

const ROWS: readonly Row[] = [
  // (a kind that never reaches the value decides nothing, V30 §18: a fallback after a value never `null`, a store that
  // replaces the value, and their copies; a fallback or an initializer's `null` that a way brings does, #4960)
  [
    "a fallback after a value never null",
    "say toString([4] otherwise null)",
    ["TSV043 «[4] otherwise null»"],
    [],
  ],
  [
    "a copy of that fallback's result",
    "let c = [4] otherwise null\nsay toString(c)",
    ["TSV043 «c»"],
    [],
  ],
  [
    "a copy tested not null of a value a guard leaves a list or null",
    "let v: list[integer]? = null\nif hostValue is list[integer] {\n  v = hostValue\n}\nlet c = v\nif c != null {\n  say toString(c)\n}",
    ["TSV043 «c»"],
    [],
  ],
  [
    "a fallback after a value a way leaves null",
    "let x: list[integer]? = null\nif hostValue == true { x = [2] }\nsay toString(x otherwise null)",
    [],
    [
      [true, "stops"],
      [false, ["null"]],
    ],
  ],
  [
    "an initializer's null a way keeps",
    "let x: list[integer]? = null\nif hostValue == true { x = [2] }\nsay toString(x)",
    [],
    [
      [true, "stops"],
      [false, ["null"]],
    ],
  ],
  [
    "an initializer's text a way keeps",
    'let s: string? = "4"\nif hostValue == true {\n  s = null\n}\nsay toInteger(s)',
    [],
    [
      [false, ["4"]],
      [true, "stops"],
    ],
  ],
  [
    "a store that replaces a value tested not null",
    "let v: list[integer]? = [4]\nif hostValue == true {\n  v = null\n}\nif v != null {\n  v = null\n  say toString(v)\n}",
    [],
    [[false, ["null"]]],
  ],
  [
    "a store on one way after a test not null",
    "let v: list[integer]? = [4]\nif hostValue == true {\n  v = null\n}\nif v != null {\n  if hostValue == false {\n    v = null\n  }\n  say toString(v)\n}",
    [],
    [
      [true, []],
      [false, ["null"]],
    ],
  ],
  // (a numeric default whose type is written: a signed literal, a variable written `integer`, a written result)
  [
    "a default of a negative whole number",
    "say toInteger([4], default: (-7))",
    [],
    [[null, ["-7"]]],
  ],
  [
    "a default variable written integer",
    "let n: integer = 4\nsay toInteger([4], default: n)",
    [],
    [[null, ["4"]]],
  ],
  [
    "a default call whose result is written integer",
    "function four: integer {\n  return 4\n}\nsay toInteger([4], default: four())",
    [],
    [[null, ["4"]]],
  ],
];

for (const [name, body, errors, runs] of ROWS)
  test(`a conversion's input is classed by every value it may hold: ${name}`, () => {
    const source = `${body}\nexit\n`;
    const compiled = routed(source);
    assert.deepEqual(
      compiled.diagnostics
        .filter((d) => d.severity === "error")
        .map((d) => `${d.code} «${source.slice(d.span.start.offset, d.span.end.offset)}»`),
      errors,
    );
    const plan = compiled.plan;
    assert.equal(plan === null, errors.length > 0);
    if (plan === null) return;
    for (const [hostValue, said] of runs) {
      const run = runGlobals(plan, { hostValue });
      // (a stop is the conversion's, over the call the last line says)
      const call = body.slice(body.lastIndexOf("say ") + 4);
      const at = source.lastIndexOf(call);
      if (said === "stops") assert.equal(run.failure, `TSR058@${at}:${at + call.length}`);
      else
        assert.deepEqual(
          run.said.map(({ text }) => text),
          said,
        );
    }
  });

// (V30 §13's errors the route keeps unplanned in every mode, #4960: where every way stores a kind that never converts
// over the one that would, and a `toInteger` default of type `number`, though it holds a whole number)
const UNPLANNED: readonly (readonly [name: string, body: string, errors: readonly string[]])[] = [
  [
    "a list on every way over an initializer's null",
    "let x: list[integer]? = null\nif hostValue == true { x = [2] } else { x = [4] }\nsay toString(x)",
    ["TSV043 «x»"],
  ],
  [
    "null on every way over an initializer's text",
    'let s: string? = "4"\nif hostValue == true {\n  s = null\n} else {\n  s = null\n}\nsay toInteger(s)',
    ["TSV043 «s»"],
  ],
  [
    "a fallback after a list on every way",
    "let x: list[integer]? = null\nif hostValue == true { x = [2] } else { x = [4] }\nsay toString(x otherwise null)",
    ["TSV043 «x otherwise null»"],
  ],
  [
    "a default written number that holds a whole number",
    "let n: number = 4\nsay toInteger([4], default: n)",
    ["TSV043 «[4]»", "TSV043 «n»"],
  ],
  [
    "a written copy of a default written number tested whole",
    "let n: number = 4\nif n is integer {\n  let c: number = n\n  say toInteger([4], default: c)\n}",
    ["TSV043 «[4]»", "TSV043 «c»"],
  ],
  [
    "an unwritten copy of a written number list's element",
    "let samples: list[number] = [4]\nlet c = samples[0]\nsay toInteger([4], default: c)",
    ["TSV043 «[4]»", "TSV043 «c»"],
  ],
  [
    "an unwritten copy of a sum of a written number",
    "let n: number = 4\nlet c = n + 0\nsay toInteger([4], default: c)",
    ["TSV043 «[4]»", "TSV043 «c»"],
  ],
];

for (const [name, body, errors] of UNPLANNED)
  test(`a conversion's input is classed by the kinds that reach it: ${name}`, () => {
    const source = `${body}\nexit\n`;
    const today = compileProject([{ path: "main.tease", source }], { globals: ["hostValue"] });
    assert.deepEqual(
      today.diagnostics
        .filter((d) => d.severity === "error")
        .map((d) => `${d.code} «${source.slice(d.span.start.offset, d.span.end.offset)}»`),
      errors,
    );
    for (const mode of MODES) {
      const { plan } = inMode(mode, () =>
        publishedRoute([{ path: "main.tease", source }], ["hostValue"]),
      );
      assert.ok(plan === null || plan === "outside", JSON.stringify(mode));
    }
  });
