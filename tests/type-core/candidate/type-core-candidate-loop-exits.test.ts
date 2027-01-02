// A use past a `while` a `break` leaves, on the candidate route (#4125, r4-473): no error where every live way out
// holds the value not `null` (V30 §13: the false edge by the condition's falsity, each `break` by a store of a literal
// or a test on its own way), and the route rule's error where some way out may carry the `null`.

import assert from "node:assert/strict";
import test from "node:test";

import type { CompilationResult } from "../../../src/compiler.js";
import { DiagnosticSeverity } from "../../../src/diagnostics.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { MODES, inMode } from "../../helpers/type-core-oracles.js";
import { candidate, runWith } from "../../helpers/type-core/type-core-candidate-setup.js";

const HEAD = 'let p: string? = null\nif hostValue is string { p = "a" }\n';
const USE = "say p.trim()";

/** A row: the code between the head and the use, and V30's answer at the use. */
const ROWS: readonly (readonly [string, string, "error" | "no error"])[] = [
  // (the issue's record of two `break`s, one in an `if`; its one-`break` record is the next test's member read)
  [
    "each break after a store",
    'while p == null { if hostValue is boolean { p = "b"\nbreak }\np = "c"\nbreak }',
    "no error",
  ],
  // (each way into the exit counts: a `break` in an `if` with no store before it, a bare `break`)
  [
    "a break in an if without a store",
    'while p == null { if hostValue is boolean { break }\np = "b"\nbreak }',
    "error",
  ],
  ["a bare break", "while p == null { break }", "error"],
  // (a test holds only its own value, in r4-473's pure condition; that clause's generated family is
  // `type-core-loop-exit-admission.test.ts`)
  [
    "a test of another value before the break",
    'let q: string? = null\nif hostValue is boolean { q = "q" }\nwhile p == null { if q != null { break }\np = "b"\nbreak }',
    "error",
  ],
  [
    "a call in the condition after the test",
    'function reset: boolean {\np = null\nreturn false\n}\nwhile p == null or reset() { p = "b"\nbreak }',
    "error",
  ],
  [
    "a call in an if's condition after the test",
    'function reset: boolean {\np = null\nreturn true\n}\nwhile p == null { p = "b"\nif p != null and reset() { break }\nexit }',
    "error",
  ],
  [
    "a signed angle tested beside the name",
    'while p == null { if hostValue is boolean { p = "b" }\nif p != null and ((-90) deg) is angle { break }\nexit }',
    "no error",
  ],
  [
    "an equality of literals beside the name",
    'while p == null { if hostValue is boolean { p = "b" }\nif 2 == 2 and p != null { break }\nexit }',
    "no error",
  ],
  [
    "a text that runs a call tested beside the name",
    'function reset: boolean {\np = null\nreturn true\n}\nwhile p == null { p = "b"\nif p != null and "${reset()}" is string { break }\nexit }',
    "error",
  ],
  [
    "an angle a call makes tested beside the name",
    'function turn: integer {\np = null\nreturn 90\n}\nwhile p == null { p = "b"\nif p != null and (turn() deg) is angle { break }\nexit }',
    "error",
  ],
  [
    "an equality with a call beside the name",
    'function turn: integer {\np = null\nreturn 90\n}\nwhile p == null { p = "b"\nif p != null and turn() == 90 { break }\nexit }',
    "error",
  ],
  // (a call after the fitting store undoes it, as a store of `null` does: the inner `while`'s row below)
  [
    "a call that stores null after the store",
    'function clear {\np = null\n}\nwhile p == null { p = "b"\nclear()\nbreak }',
    "error",
  ],
  // (every way out, not one: a store on one of two ways to the `break`)
  [
    "a store on one way to one of two breaks",
    'while p == null { if hostValue is boolean { p = "b"\nbreak }\nbreak }',
    "error",
  ],
  // (an inner `while` passes on what each way out of it holds: the store before it, a `null` its body stores)
  [
    "an inner while between the store and the break",
    'while p == null { p = "b"\nwhile hostValue is boolean { }\nbreak }',
    "no error",
  ],
  [
    "a null stored in an inner while",
    'while p == null { p = "b"\nwhile hostValue is boolean { p = null }\nbreak }',
    "error",
  ],
  // (and an inner `while` that no `break` leaves holds its condition's falsity on its own false edge, V30 §13)
  [
    "a break after an inner while that only exits",
    "while p == null { while p == null { exit }\nbreak }",
    "no error",
  ],
  [
    "a break after an inner while a break leaves",
    "while p == null { while p == null { break }\nbreak }",
    "error",
  ],
  // (the loop's proof closes only the ways through it: an `if` around it without an `else`)
  [
    "the loop in an if without an else",
    'if hostValue is boolean { while p == null { p = "b"\nbreak } }',
    "error",
  ],
];

/** The use's diagnostics' worst severity: "error", "warning" or "none". */
function atUse(result: CompilationResult, source: string): "error" | "warning" | "none" {
  const at = source.lastIndexOf(USE);
  const here = result.diagnostics.filter(
    (d) => d.span.start.offset >= at && d.span.start.offset < at + USE.length,
  );
  if (here.some((d) => d.severity === DiagnosticSeverity.Error)) return "error";
  return here.length > 0 ? "warning" : "none";
}

test("past a while a break leaves, the route rule's error stands only where some way out may carry the null (#4125)", () => {
  const wrong: string[] = [];
  for (const [name, code, expected] of ROWS) {
    const source = `${HEAD}${code}\n${USE}\nexit\n`;
    for (const mode of MODES)
      inMode(mode, () => {
        const result = candidate(source);
        const erred = atUse(result, source) === "error";
        if (erred !== (expected === "error") || erred !== (result.plan === null))
          wrong.push(`${name} (${JSON.stringify(mode)})`);
      });
  }
  assert.deepEqual(wrong, []);
});

test("a use the loop's proof frees keeps the checks its if twin's plan has, and its runs give the stored value (#4125)", () => {
  // (the uses: a member read, the issue's record of one `break` after a store; a count, a typed store and arithmetic;
  // typed stores of a list and of a signed angle)
  const count = "let r: integer? = null\nif hostValue is boolean { r = 7 }\n";
  const list = "let r: list[integer]? = null\nif hostValue is boolean { r = [8] }\n";
  const angle = "let r: angle? = null\nif hostValue is boolean { r = 30 deg }\n";
  for (const [head, name, store, use] of [
    [HEAD, "p", '"b"', USE],
    [count, "r", "2", 'repeat r { say "a" }'],
    [count, "r", "2", "let n: integer = r\nsay n"],
    [count, "r", "2", "say r - 1"],
    [list, "r", "[7]", "let n: list[integer] = r\nsay n[0]"],
    [angle, "r", "-(pi rad)", 'let n: angle = r\nsay "ok"'],
  ] as const) {
    const loop = `${head}while ${name} == null { ${name} = ${store}\nbreak }\n${use}\nexit\n`;
    const twin = `${head}if ${name} == null { ${name} = ${store} }\n${use}\nexit\n`;
    for (const mode of MODES)
      inMode(mode, () => {
        const compiled = candidate(loop);
        const looped = compiled.plan;
        const plan = candidate(twin).plan;
        assert.ok(looped !== null && plan !== null, loop);
        if (use === USE) assert.notEqual(atUse(compiled, loop), "error", loop);
        const kinds = (checks: ReturnType<typeof planCheckList>) =>
          checks.map(({ field, type, place }) => ({ field, type, place }));
        assert.deepEqual(kinds(planCheckList(looped)), kinds(planCheckList(plan)), loop);
        for (const hostValue of [true, "x"])
          assert.deepEqual(runWith(looped, hostValue), runWith(plan, hostValue), loop);
      });
  }
});
