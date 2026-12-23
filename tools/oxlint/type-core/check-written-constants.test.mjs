import assert from "node:assert/strict";
import test from "node:test";

import { writtenConstantDiagnostics } from "./check-written-constants.mjs";

/** The lines the check reports in one module of `lines`. */
const reported = (lines, allowed = {}) =>
  writtenConstantDiagnostics([{ file: "src/scratch.ts", text: lines.join("\n") }], allowed).map(
    ({ line }) => line,
  );

test("a new list of constants is reported in each form it can be written in", () => {
  const forms = {
    "a set": [1, 'const PLAIN = new Set(["numberLiteral", "booleanLiteral", "nullLiteral"]);'],
    "an array with a sign's form": [
      1,
      'const plain = (at) => ["numberLiteral", "unaryExpression", "stringLiteral"].includes(at.kind);',
    ],
    "a record": [1, 'const KIND = { numberLiteral: "number", "durationLiteral": "duration" };'],
    "a computed key": [1, 'const KIND = { ["numberLiteral"]: "number", stringLiteral: "string" };'],
    "elements with a type": [
      1,
      'const PLAIN = ["numberLiteral" as const, "booleanLiteral" as const];',
    ],
    "cases with one body": [
      3,
      "switch (at.kind) {",
      '  case "identifier": return names(at);',
      '  case "numberLiteral":',
      '  case "regexLiteral": return true;',
      "}",
    ],
    "a case for each kind": [
      2,
      "switch (at.kind) {",
      '  case "numberLiteral": return at.numericType;',
      '  case "booleanLiteral": return "boolean";',
      "}",
    ],
  };
  for (const [form, [line, ...lines]] of Object.entries(forms))
    assert.deepEqual(reported(lines), [line], form);
});

test("a list that asks another question passes: no number, a form that is no constant, a map's pairs, two nodes", () => {
  assert.deepEqual(
    reported([
      'const TEXTS = new Set(["stringLiteral", "nullLiteral"]);',
      'const CARRIED = new Set(["identifier", "numberLiteral", "nullLiteral"]);',
      'const LIKE = new Map([["numberLiteral", "stringLiteral"], ["nullLiteral", "stringLiteral"]]);',
      'if ((a.kind === "numberLiteral" && b.kind === "identifier") ||',
      '  (a.kind === "stringLiteral" && b.kind === "callExpression")) stop();',
    ]),
    [],
  );
});

test("a named list passes; a second one in its function, and one that is gone, are reported", () => {
  const list = '  use(["numberLiteral", "nullLiteral"]);';
  const allowed = { "src/scratch.ts walk": [1, "a walk"] };
  assert.deepEqual(reported(["function walk() {", list, "}"], allowed), []);
  assert.deepEqual(reported(["function walk() {", list, list, "}"], allowed), [3]);
  assert.deepEqual(reported(["function walk() {", "}"], allowed), [1]);
});
