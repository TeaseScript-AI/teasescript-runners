// A `null` from outside passes into a place without a written type (V30 §12; owner decision, 25 December 2026, 180579 on
// #7927): the place may be `null` from then on, so a use that fails on it warns and is checked when the script runs, and
// never is an error; a check or a fallback before it ends that. A `null` the script writes itself keeps its error, also
// where one from outside can reach the same place. A text still stops at the copy, and a written type takes a `null`
// only where it says so.

import assert from "node:assert/strict";
import test from "node:test";

import { compileSourceWithBackend } from "../../src/compiler.js";
import { CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import { type SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { runGlobals } from "../helpers/type-core-route.js";

/** What brings `from` into a place whose kind a whole number decides, and how the place is read then. */
const PLACES: Readonly<
  Record<string, (from: string) => readonly [lines: readonly string[], read: string]>
> = {
  "a variable that held a whole number": (from) => [["let n = 3", `n = ${from}`], "n"],
  "a variable that a later store decides": (from) => [
    [`let n = ${from}`, "function later { n = 4 }"],
    "n",
  ],
  "a field": (from) => [["let s = {volume: 3}", `s.volume = ${from}`], "s.volume"],
  "an element": (from) => [["let xs = [3]", `xs[0] = ${from}`], "xs[0]"],
  "an added element": (from) => [["let xs = [3]", `xs.add(${from})`], "xs[1]"],
  "a dict's value": (from) => [["let d = dict{a: 3}", `d["a"] = ${from}`], 'd["a"]'],
  "a cell of a list literal": (from) => [[`let xs = [3, ${from}]`], "xs[1]"],
  "a cell of a list in a list": (from) => [[`let xs = [[3], [${from}]]`], "xs[1][0]"],
  "a field of an object in a list": (from) => [[`let xs = [{p: 3}, {p: ${from}}]`], "xs[1].p"],
  "a result": (from) => [[`function give { return ${from} }`, "let n = 3", "n = give()"], "n"],
  // (an element of what a call brought: the `null` in it is no more the script's own there)
  "an element in a loop, of a list made of a function's parameters": (from) => [
    [
      "let xs = []",
      "function put(p, q) { xs = [p, q] }",
      `put(2, ${from})`,
      "let n = 3",
      "for x in xs { n = x }",
    ],
    "n",
  ],
  "an element, wherever it stands, of a list that a function gives back": (from) => [
    ["function same(x) { let y = x", "return y }", `let xs = same([3, ${from}])`, "let at = [1]"],
    "xs[at[0]]",
  ],
  "a copy": (from) => [["let m = 3", `m = ${from}`, "let n = m"], "n"],
  "a variable that a function fills": (from) => [
    ["let n = 3", `function fill { n = ${from} }`, "fill()"],
    "n",
  ],
};

interface Outcome {
  /** The codes of the errors, or of the warnings where there are none, each with its line. */
  readonly told: readonly string[];
  readonly end: string;
}
function outcomeOf(lines: readonly string[], h: SerializableRuntimeValue): Outcome {
  const source = `${lines.join("\n")}\nexit\n`;
  const { diagnostics, plan } = compileSourceWithBackend(source, { globals: ["h"] }, CORE_BACKEND);
  const told = (severity: string) =>
    diagnostics
      .filter((one) => one.severity === severity)
      .map(({ code, span }) => `${code}@${span.start.line + 1}`);
  if (plan === null) return { told: told("error"), end: "an error" };
  const ran = runGlobals(plan, { h });
  const failed = ran.failure === null ? null : /^(\w+)@(\d+)/.exec(ran.failure)!;
  const line = failed === null ? 0 : source.slice(0, Number(failed[2])).split("\n").length;
  return {
    told: told("warning"),
    end: failed === null ? ran.said.map(({ text }) => text).join(" ") : `stops at ${line}`,
  };
}

for (const [name, place] of Object.entries(PLACES))
  test(`a null from outside in ${name}`, () => {
    const [before, read] = place("h");
    const use = before.length + 1;
    for (const [what, linesOf] of [
      ["an operation", (one: string) => [`let more = ${one} + 1`, 'say "${more}"']],
      ["a written type", (one: string) => [`let more: integer = ${one}`, 'say "${more}"']],
    ] as const) {
      const lines = linesOf(read);
      const bare = outcomeOf([...before, ...lines], null);
      assert.equal(bare.end, `stops at ${use}`, what);
      assert.ok(
        bare.told.some((one) => one.endsWith(`@${use}`)),
        `${what}: ${bare.told.join(" ")}`,
      );
      // (with a whole number the same script plays, and with a text it stops at the copy)
      assert.match(outcomeOf([...before, ...lines], 4).end, /^[45]$/, what);
      assert.match(outcomeOf([...before, ...lines], "loud").end, /^stops at /, what);
      const checked = [
        ...before,
        `let v = ${read}`,
        "if v != null {",
        ...linesOf("v"),
        "}",
        'say "end"',
      ];
      assert.equal(outcomeOf(checked, null).end, "end", what);
    }
    const repaired = [...before, `if ${read} == null { ${read} = 5 }`, `say "\${${read}}"`];
    assert.equal(outcomeOf(repaired, null).end, "5");
  });

test("a null of the script's own decides", () => {
  const use = ["let more: integer = n", 'say "${more}"'];
  for (const lines of [
    ["let n = 3", "n = null", ...use],
    ["let n = 3", "if h == 1 { n = h } else { n = null }", ...use],
    ["let n = h", "if n == 1 { n = null }", ...use],
  ])
    assert.equal(outcomeOf(lines, null).end, "an error", lines.join("\n"));
});

test("a default of `null` for data of an unknown type is no null of the script's own (V30 §18)", () => {
  for (const from of ['fromJson("null", default: null)', "h otherwise null"])
    for (const before of [[`let n = ${from}`], ["let n = 3", `n = ${from}`]]) {
      const { told, end } = outcomeOf([...before, "let more: integer = n", 'say "${more}"'], null);
      const use = before.length + 1;
      assert.equal(end, `stops at ${use}`, before.join("\n"));
      assert.ok(told.includes(`TSV041@${use}`), `${before.join("\n")}: ${told.join(" ")}`);
    }
  // (of a list of whole numbers it makes the read optional)
  const lines = [
    "let xs = [3]",
    "xs[0] = h",
    "let n = xs.get(9, default: null)",
    "let more: integer = n",
  ];
  assert.equal(outcomeOf(lines, 4).end, "an error");
});

test("a written type takes a null only where it says so", () => {
  assert.equal(outcomeOf(["let n: integer = h", 'say "${n}"'], null).end, "stops at 1");
  assert.equal(outcomeOf(["let n: integer? = h", 'say "${n}"'], null).end, "null");
  assert.equal(
    outcomeOf(["let m: integer = 3", "m = h", "let n = m", 'say "${n}"'], null).end,
    "stops at 2",
  );
});

test("each part of an object or a list from outside may be null", () => {
  const settings: SerializableRuntimeValue = {
    kind: "object",
    properties: [{ name: "volume", value: null }],
  };
  const repair = ["if s.volume == null { s.volume = 5 }", 'say "${s.volume}"'];
  assert.equal(outcomeOf(["let s = h", ...repair], settings).end, "5");
  assert.equal(outcomeOf(["if h is object {", "let s = h", ...repair, "}"], settings).end, "5");
  assert.equal(outcomeOf(["let whole: object = h", "let s = whole", ...repair], settings).end, "5");
  assert.equal(
    outcomeOf(["let s = h", "if s[0] == null { s[0] = 5 }", 'say "${s[0]}"'], {
      kind: "list",
      items: [null, 2],
    }).end,
    "5",
  );
});
