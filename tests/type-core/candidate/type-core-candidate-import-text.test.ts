import assert from "node:assert/strict";
import test from "node:test";

import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";

// `importText` (V30 §31) gives its text or, on Cancel, `null`: a `string?` that waits for the player like an ask.

/** The route's answer in the four modes, which must agree: each diagnostic as `severity code@text`, then its plan. */
function answer(source: string): string {
  const each = MODES.map((mode) =>
    inMode(mode, () => {
      const route = publishedRoute([{ path: "main.tease", source }], []);
      if (route.plan === "outside") return `refused: ${route.outside}`;
      return [
        ...route.diagnostics.map(
          (d) => `${d.severity} ${d.code}@${source.slice(d.span.start.offset, d.span.end.offset)}`,
        ),
        route.plan === null ? "no plan" : "plan",
      ].join(" | ");
    }),
  );
  assert.ok(
    each.every((one) => one === each[0]),
    `the four modes answer apart: ${each.join(" / ")}`,
  );
  return each[0]!;
}

test("the null a cancel gives is a compile error at a use that takes text only, and plans where a fallback or a test takes it (V30 §18, ADR 0021 rule 1.9)", () => {
  const rows: readonly (readonly [source: string, expected: string])[] = [
    ["let t = importText()\nsay t.length\nexit\n", "error TSV043@t.length | no plan"],
    ['let t = importText()\nsay (t otherwise "").length\nexit\n', "plan"],
    ["let t = importText()\nif t != null {\n  say t.length\n}\nexit\n", "plan"],
  ];
  for (const [source, expected] of rows) assert.equal(answer(source), expected, source);
});

test("add and addAll of an import plan for a list of text that takes `null` (V30 §16, ADR 0021 rule 1.3)", () => {
  assert.equal(
    answer(
      "let notes: list[string?] = []\nnotes.add(importText())\nnotes.addAll([importText()])\nsay notes[0]\nexit\n",
    ),
    "plan",
  );
});

test("a literal `null` or blank prefill on the import warns and plans (V30 §20, §31; owner, 2026-11-29, #4794)", () => {
  // (the warning stands at the literal, also inside its parentheses)
  for (const [prefill, at] of [
    ["null", "null"],
    ['"  "', '"  "'],
    ["((null))", "null"],
  ])
    assert.equal(
      answer(`let b = importText(prefill: ${prefill})\nexit\n`),
      `warning TSV039@${at} | plan`,
    );
});

test("a text prefill that may be `null` plans, on the import and on askText; a computed number errs and outside data warns (V30 §20, §31)", () => {
  assert.equal(answer("let a = importText()\nlet b = importText(prefill: a)\nexit\n"), "plan");
  assert.equal(
    answer(
      'let s: string? = load("notes", default: null)\nlet b = askText "q", prefill: s\nexit\n',
    ),
    "plan",
  );
  assert.equal(
    answer("let n = 3\nlet b = importText(prefill: n)\nexit\n"),
    "error TSV039@n | no plan",
  );
  // (outside data the analysis does not type: V30's warning, and the check as the dialog opens)
  const stored = 'load("sa" + "ved", default: null)';
  assert.equal(
    answer(`let b = importText(prefill: ${stored})\nexit\n`),
    `warning TSV078@${stored} | plan`,
  );
});

test("a check made before the import is kept where nothing may change the value while it waits, and warned where a block may (ADR 0021 rules 5.5 and 5.6)", () => {
  const check =
    'let x: string? = "a"\nBLOCKif x != null {\n  let t = importText()\n  say x.length\n}\nexit\n';
  assert.equal(answer(check.replace("BLOCK", "")), "plan");
  assert.equal(
    answer(check.replace("BLOCK", 'showPermanentButton "Clear" {\n  x = null\n}\n')),
    "warning TSV043@x.length | plan",
  );
});
