// What a built-in operation gives, told by what a creator meets where its result is stored, read or used: V30's error,
// its warning with the run-time check, or nothing (#8080). Each expected answer is V30's, of the section a test names.

import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";
import { planCheckList } from "../helpers/plan-checks.js";

/** A script's errors and warnings by code and line, then its plan's checks by line, or that it has no plan. */
function told(source: string): string {
  const { diagnostics, plan } = compileSource(`${source}\nexit\n`, { globals: ["hostValue"] });
  return [
    ...diagnostics.map(({ severity, code, span }) => `${severity} ${code}@${span.start.line + 1}`),
    ...(plan === null ? ["no plan"] : planCheckList(plan).map(({ line }) => `check@${line}`)),
  ].join(", ");
}

function gives(cases: readonly (readonly [source: string, answer: string])[]): void {
  for (const [source, answer] of cases) assert.equal(told(source), answer, source);
}

test("a copy of a list that may be null is a collection: one error says the null (V30 §§13, 16)", () => {
  gives([
    [
      "let xs: list[integer]? = [1]\nif chance(50) { xs = null }\nlet v = xs.take(1)\nsay v.length",
      "error TSV043@3, no plan",
    ],
  ]);
});

test("a new collection's elements are numbers where its operand's written type says number (V30 §§12, 16)", () => {
  const lists = "let xs: list[number] = [1, 2]\nlet more: list[number] = [1]\n";
  const tested = (use: string): string => `${lists}if xs is list[integer] { ${use} }`;
  gives([
    [`${lists}repeat xs.take(1)[0] {}`, "error TSV011@3, no plan"],
    // (the test proves the one list whole, not the other)
    [tested("repeat xs.take(1)[0] {}"), ""],
    [tested("repeat (xs + [1])[0] {}"), ""],
    [tested("repeat (xs + more)[0] {}"), "error TSV011@3, no plan"],
    // (a test of the list says nothing of its elements)
    [
      "let xs: list[number]? = [1]\nif chance(50) { xs = null }\nif xs != null { repeat xs.take(1)[0] {} }",
      "error TSV011@3, no plan",
    ],
    [
      "let xs: list[number] = hostValue\nif xs is list[integer] {\n  let ys = xs + [1]\n  let n: integer = ys[0]\n}",
      "warning TSV041@1, warning TSV041@1, check@1",
    ],
  ]);
});

test("a copy or a sum of a list whose content is unknown takes no check from a save and refuses no function", () => {
  const checks = (source: string): readonly (number | null)[] | null => {
    const { plan } = compileSource(`${source}\nexit\n`, { globals: ["hostValue"] });
    return plan === null ? null : planCheckList(plan).map(({ line }) => line);
  };
  // (the save's check is of `r`, whose value comes from outside)
  assert.deepEqual(
    checks(
      'let xs: list[number]? = hostValue\nlet r = {a: hostValue}\nif xs != null { save {n: xs.take(1)[0], rows: [{a: 1}, r]} as "k" }',
    ),
    [1, 3],
  );
  assert.deepEqual(
    checks(
      'function f(v, xs: list) {\n  if v is string { return v }\n  if xs is list[integer] {\n    let ys = xs + [1]\n    return ys[0]\n  }\n  return v\n}\nlet other = f(true, [1])\nsay f("a", [2]).uppercase()',
    ),
    [],
  );
});

test("an `addAll` of a list that may be null is an error, and only a warning where it cannot run (V30 §13)", () => {
  const words =
    'let words = ["x"]\nlet more: list[string]? = ["y"]\nif chance(50) { more = null }\n';
  gives([
    [`${words}words.addAll(more)`, "error TSV043@4, no plan"],
    [`${words}if more != null { words.addAll(more) }`, "check@4"],
    // (an outside list beside the null hides no error)
    [
      'let words = ["x"]\nlet g = ["a"]\ng = hostValue\nif chance(50) { g = null }\nwords.addAll(g)',
      "warning TSV041@3, warning TSV041@5, error TSV043@5, no plan",
    ],
    [`${words}if false { words.addAll(more) }`, "warning TSV065@4, check@4"],
  ]);
});
