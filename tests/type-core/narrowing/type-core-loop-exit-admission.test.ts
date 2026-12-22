// The loop-exit proof's admission (#4125's design round 2, r4-473): its three closed clauses, the stored value, the
// tested operand and the condition, over a generated family of every literal form the parser makes, each with every
// wrapper (parentheses, a sign, a unit, a sign on a unit's amount), beside names and computations.

import assert from "node:assert/strict";
import test from "node:test";

import type { Expression } from "../../../src/ast.js";
import {
  ANGLE_UNITS,
  CALENDAR_DURATION_UNITS,
  DURATION_UNITS,
} from "../../../src/language-facts.js";
import { parse } from "../../../src/parser.js";
import { WorkLedger } from "../../../src/type-inference/core/budget.js";
import {
  inertLiteral,
  literalForm,
  pureCondition,
  pureTestOperand,
  storesNonNull,
} from "../../../src/type-inference/core/narrowing/loop-exit-admission.js";

/** What a base is, as V30 reads it: a number, a quantity with a literal amount, another literal, or a computation. */
type Base =
  | "number"
  | "quantity"
  | "scalar"
  | "null"
  | "text"
  | "interpolated"
  | "aggregate"
  | "name"
  | "computed";

const BASES: readonly (readonly [string, Base])[] = [
  ["7", "number"],
  ["2.5", "number"],
  ["pi", "number"],
  ...DURATION_UNITS.map((unit) => [`2 ${unit}`, "quantity"] as const),
  ...CALENDAR_DURATION_UNITS.map((unit) => [`2 calendar ${unit}`, "quantity"] as const),
  ...ANGLE_UNITS.map((unit) => [`90 ${unit}`, "quantity"] as const),
  ["true", "scalar"],
  ["/a/i", "scalar"],
  ["null", "null"],
  ['"a"', "text"],
  ['"a ${x}"', "interpolated"],
  ["[7]", "aggregate"],
  ["set[7]", "aggregate"],
  ["dict{n: 7}", "aggregate"],
  ["{ n: 7 }", "aggregate"],
  ["x", "name"],
  ["f()", "computed"],
  ["x + 1", "computed"],
  ["x.n", "computed"],
  ["x[0]", "computed"],
  ["f() deg", "computed"],
  ["x s", "computed"],
];

/** A wrapper around a base, and the form it leaves for each kind of base (`undefined`: no literal form). */
const WRAPPERS: readonly (readonly [(b: string) => string, (base: Base) => string | undefined])[] =
  [
    [(b) => b, bare],
    [(b) => `((${b}))`, bare],
    [(b) => `-(${b})`, (base) => (base === "number" || base === "quantity" ? "scalar" : undefined)],
    [(b) => `+(${b})`, (base) => (base === "number" || base === "quantity" ? "scalar" : undefined)],
    [(b) => `-(-(${b}))`, () => undefined],
    [(b) => `(${b}) deg`, (base) => (base === "number" ? "scalar" : undefined)],
    [(b) => `(${b}) s`, (base) => (base === "number" ? "scalar" : undefined)],
    [(b) => `(-(${b})) rad`, (base) => (base === "number" ? "scalar" : undefined)],
  ];

function bare(base: Base): string | undefined {
  if (base === "number" || base === "quantity") return "scalar";
  if (base === "interpolated") return "text";
  return base === "name" || base === "computed" ? undefined : base;
}

/** The expression a source text parses to, with no parse diagnostic. */
function expression(text: string): Expression {
  const result = parse(`let x = 1\nlet y = ${text}\n`);
  assert.deepEqual(
    result.diagnostics.map((d) => d.code),
    [],
    text,
  );
  const statement = result.program.statements[1];
  assert.ok(statement?.kind === "letStatement", text);
  return statement.initializer;
}

/** Every base with every wrapper: its text, its expected literal form, and whether it is a bare name. */
function family(): { text: string; form: string | undefined; name: boolean }[] {
  return BASES.flatMap(([b, base]) =>
    WRAPPERS.map(([wrap, form], at) => ({
      text: wrap(b),
      form: form(base),
      name: base === "name" && at < 2,
    })),
  );
}

test("a store fits by a literal form but null, an operand and a condition by a form that runs no code (#4125)", () => {
  const work = new WorkLedger(Number.MAX_SAFE_INTEGER);
  const wrong: string[] = [];
  const members = family();
  for (const { text, form, name } of members) {
    const e = expression(text);
    const inert = form === "scalar" || form === "null" || (form === "text" && !text.includes("${"));
    const got = {
      form: literalForm(e, work),
      stores: storesNonNull(e, work),
      inert: inertLiteral(e, work),
      operand: pureTestOperand(e, work),
      test: pureCondition(expression(`p != null and (${text}) is integer`), work),
      reversed: pureCondition(expression(`not ((${text}) == null) and p != null`), work),
      either: pureCondition(expression(`false or ((${text}) is integer) or p == null`), work),
    };
    const want = {
      form,
      stores: form !== undefined && form !== "null",
      inert,
      operand: name || inert,
      test: name || inert,
      reversed: name || inert,
      either: name || inert,
    };
    if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${text}: ${JSON.stringify(got)}`);
  }
  // (an equality or inequality is pure between two inert literals alone, in either position, beside the name's test)
  for (const left of members)
    for (const right of members.filter(({ text }) => text === "7" || text === "f()"))
      for (const operator of ["==", "!="])
        for (const [a, b] of [
          [left, right],
          [right, left],
        ] as const) {
          const inert = (m: (typeof members)[number]) =>
            m.form === "scalar" ||
            m.form === "null" ||
            (m.form === "text" && !m.text.includes("${"));
          const condition = `p != null and ((${a.text}) ${operator} (${b.text}))`;
          if (pureCondition(expression(condition), work) !== (inert(a) && inert(b)))
            wrong.push(condition);
        }
  assert.deepEqual(wrong, []);
});
