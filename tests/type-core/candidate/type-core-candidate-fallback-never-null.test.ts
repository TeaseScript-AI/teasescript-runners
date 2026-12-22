// The fallback of an `otherwise` whose left operand is never `null`, on the candidate route (#3976): the fallback never
// runs, so the value is the left's (V30 §18, ADR 0021 rule 7.1), and a first store of it decides its place by the left's
// kind (rules 1.1, 1.6, 1.7), so a later store of another kind is the compile error at that store, with no plan.

import assert from "node:assert/strict";
import test from "node:test";

import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { runGlobals } from "../../helpers/type-core-route.js";

const GLOBALS = ["hostValue", "hostIndex"];
const CHOICE = 'let c = askChoice ["a", null]\n';

/** A row: its source, and the route's errors as `code «site»`, written from the rules above before any engine ran. */
type Row = readonly [name: string, source: string, errors: readonly string[]];

const ROWS: readonly Row[] = [
  // (#3976's form 6: `"a" otherwise hostValue` is text, so the outer `otherwise` is text)
  [
    "a nested fallback whose outside arm no run reaches",
    `${CHOICE}let q = c otherwise ("a" otherwise hostValue)\nq = 8`,
    ["TSV041 «8»"],
  ],
  ["a literal left", 'let q = "a" otherwise hostValue\nq = 8', ["TSV041 «8»"]],
  [
    "a chain's link after one never null",
    `${CHOICE}let q = c otherwise "b" otherwise hostValue\nq = 8`,
    ["TSV041 «8»"],
  ],
  // (a missing position is an error the fallback does not catch, V30 §18; a load's stored value is never `null`,
  // V30 §25)
  [
    "an element read",
    'let xs = ["a"]\nlet q = xs[hostIndex] otherwise hostValue\nq = 8',
    ["TSV041 «8»"],
  ],
  [
    "a load with a default",
    'let q = load("k", default: "x") otherwise hostValue\nq = 8',
    ["TSV041 «8»"],
  ],
  // the controls: a left that may be `null` keeps its outside fallback, which decides nothing (rule 1.7), and a left
  // with no value (an empty list's element) proves nothing
  ["a left that may be null", `${CHOICE}let q = c otherwise hostValue\nq = 8`, []],
  ["an empty list's element", "let xs = []\nlet q = xs[0] otherwise hostValue\nq = 8", []],
  // (a loop whose left is a copy of the fallback's own result)
  [
    "a fallback whose left reads its own result",
    'let v = 1\nif hostValue == 1 {\n  v = null\n}\nif v != null {\n  while askBoolean "More?" {\n    let w = v\n    v = w otherwise null\n  }\n}',
    [],
  ],
];

for (const [name, body, errors] of ROWS)
  test(`a fallback after a left never null is not the value: ${name}`, () => {
    const source = `${body}\nexit\n`;
    for (const mode of HELD_MODES) {
      const compiled = mode.run(() => publishedRoute([{ path: "main.tease", source }], GLOBALS));
      const found = compiled.diagnostics
        .filter((d) => d.severity === "error")
        .map((d) => `${d.code} «${source.slice(d.span.start.offset, d.span.end.offset)}»`);
      assert.deepEqual(found, errors, `${name}, ${mode.name}`);
      assert.notEqual(compiled.plan, "outside", `${name}, ${mode.name}: answered`);
      assert.equal(compiled.plan === null, errors.length > 0, `${name}, ${mode.name}: plan`);
    }
  });

// (the literal reaches the use for host values of another kind too, 5 and null)
test("a literal left with an outside fallback runs on every host value", () => {
  const source = "let o = {n: 1} otherwise hostValue\nsay o.n + 1\nexit\n";
  const plan = publishedRoute([{ path: "main.tease", source }], GLOBALS).plan;
  assert.ok(plan !== null && plan !== "outside");
  for (const hostValue of [5, null])
    assert.deepEqual(
      runGlobals(plan, { hostValue, hostIndex: 0 }).said.map(({ text }) => text),
      ["2"],
    );
});
