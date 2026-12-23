import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "../../src/parser.js";
import { type ConstantKind, writtenConstant } from "../../src/written-constant.js";

function writtenKindOf(value: string): ConstantKind | null {
  const { program, diagnostics } = parse(`let x = ${value}\nexit`);
  assert.deepEqual(diagnostics, [], value);
  const statement = program.statements[0];
  assert.ok(statement?.kind === "letStatement", value);
  return writtenConstant(statement.initializer);
}

test("a constant keeps its kind through signs, units and parentheses", () => {
  const rows: readonly (readonly [ConstantKind, readonly string[]])[] = [
    ["integer", ["5", "-5", "-(+5)", "((5))"]],
    ["number", ["2.5", "-2.5", "2.0"]],
    ["duration", ["5 s", "-5 s", "-(5 s)", "(5) s", "(-5) s"]],
    ["calendarDuration", ["2 calendar days", "-(2 calendar days)", "(2) calendar days"]],
    ["angle", ["90 deg", "-90 deg", "(-90) deg", "-(90 deg)"]],
    ["string", ['("a")']],
    ["boolean", ["true", "(false)"]],
    ["null", ["(null)"]],
    ["regex", ["(/a/)"]],
  ];
  for (const [kind, values] of rows)
    for (const value of values) assert.equal(writtenKindOf(value), kind, value);
});

test("a value that is read, computed or built is no constant, nor is a sign or a unit on what takes none", () => {
  for (const value of [
    "-n",
    "(n) s",
    "2 * 3",
    "(2 * 3) s",
    '"a${n}"',
    "not true",
    "[1]",
    "f(5)",
    '-"a"',
    "-null",
    "((5 s)) deg",
  ])
    assert.equal(writtenKindOf(value), null, value);
});
