import assert from "node:assert/strict";
import baseTest from "node:test";

import type { Program } from "../../src/ast.js";
import { parse } from "../../src/parser.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { firstStop, saidTexts } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Inside `()`, `[]`, and object literals a line break does not end an expression (V30 §1), so a binary operator or the
// `.` of a property may also start the continued line, and the expression means what it means on one line. At top level
// and in a block body the line break ends the statement, and neither may start the next line.

const BREAK = "\n    ";

function shape(program: Program): string {
  return JSON.stringify(program, (key, value: unknown) =>
    /span$/iu.test(key) ? undefined : value,
  );
}

function assertParsesAsOneLine(continued: string): Program {
  const result = parse(continued);
  const flat = parse(continued.replaceAll(BREAK, " "));
  assert.deepEqual([result.diagnostics, flat.diagnostics], [[], []], continued);
  assert.equal(shape(result.program), shape(flat.program), continued);
  return result.program;
}

function diagnosticCodes(source: string): string[] {
  return parse(source).diagnostics.map((diagnostic) => diagnostic.code);
}

test("every binary operator may start a continued line inside parentheses", () => {
  const arithmetic = ["*", "/", "%", "+", "-", "..", "..=", "otherwise"];
  const comparison = ["==", "!=", "<", "<=", ">", ">=", "and", "or"];
  const operators = [...arithmetic, ...comparison];
  for (const operator of operators) assertParsesAsOneLine(`let r = (a${BREAK}${operator} b)`);
  assertParsesAsOneLine(`let r = (a${BREAK}is integer)`);
  assertParsesAsOneLine(`let r = (a${BREAK}is not string)`);
  // After a type test, which ends without an arithmetic operand.
  assertParsesAsOneLine(`let r = (a is integer${BREAK}and b)`);
});

test("an operator or the '.' of a property may start a continued line in every bracket context", () => {
  for (const source of [
    `let r = [a${BREAK}.length${BREAK}+ b]`,
    `let r = set[a${BREAK}+ b]`,
    `let r = xs[a${BREAK}.length${BREAK}+ b]`,
    `let r = max(a${BREAK}.length${BREAK}+ b, 0)`,
    `let r = f(x: a${BREAK}+ b)`,
    `function f(x: integer = a${BREAK}.length${BREAK}+ b) { }`,
    `say("Hello "${BREAK}+ name)`,
    `let r = { v: a${BREAK}+ b }`,
    `let r = dict{ v: a${BREAK}+ b }`,
    `let r = dict{ [a${BREAK}+ b]: 1 }`,
    `let r = findImages(where: "bedroom"${BREAK}and "punishment")`,
  ])
    assertParsesAsOneLine(source);
});

test("the '.' of a method, of an element and of a chain may start a continued line", () => {
  for (const source of [
    `let r = (a${BREAK}.trim()${BREAK}.length)`,
    // `instant` is a pacing only where nothing goes on from it.
    `let r = (say "Hi", instant${BREAK}.pause)`,
    // The message ends where it does on one line: with another element behind it, after a unit, and after a type.
    `let r = [say prose -score${BREAK}.loss, 1 s, b]`,
    `let r = [say prose -score, times${BREAK}.pause, b]`,
    `let r = (say prose -score, delay s${BREAK}.text)`,
    `let r = (say prose -score is integer${BREAK}.text)`,
    // Empty braces may be a value that goes on, and no block.
    `let r = (timer async {}${BREAK}.duration)`,
    `let r = { v: a${BREAK}.b${BREAK}+ c }`,
    `let r = dict{ v: a[0]${BREAK}.b }`,
    `say """\${(a${BREAK}.trim())}"""`,
  ])
    assertParsesAsOneLine(source);
});

test("a sign that starts a continued line after a value subtracts, as on one line", () => {
  // A line break inside `[]` separates no elements: commas do (V30 §16).
  const source = `let r = [1, 2${BREAK}-3]`;
  const statement = assertParsesAsOneLine(source).statements[0];
  assert.ok(statement?.kind === "letStatement");
  const list = statement.initializer;
  assert.ok(list.kind === "listLiteral");
  assert.deepEqual(
    list.elements.map((element) => element.kind),
    ["numberLiteral", "binaryExpression"],
  );
});

test("an operator that starts a continued line gets the errors it gets on one line", () => {
  // Comparisons and ranges do not chain (V30 §5); each symbol names the word to write and parses as it (V30 §39).
  for (const [source, codes] of [
    [`let r = (a < b${BREAK}< c)`, ["TSP020"]],
    [`let r = (a .. b${BREAK}.. c)`, ["TSP022"]],
    [`let r = (p${BREAK}&& q)`, ["TSP037"]],
    [`let r = (p${BREAK}|| q)`, ["TSP037"]],
    [`let r = (n${BREAK}?? 0)`, ["TSP037"]],
  ] as const) {
    assert.deepEqual(diagnosticCodes(source), codes, source);
    assert.deepEqual(diagnosticCodes(source.replaceAll(BREAK, " ")), codes, source);
  }
});

test("parentheses inside an interpolation continue an expression before an operator", () => {
  assertParsesAsOneLine(`say """\${(a${BREAK}+ b)}"""`);
});

test("in a message inside brackets every other line break keeps its meaning", () => {
  const same = (value: string) => `let r = ("""\${first == ${value}}""")`;
  const deduction = `say prose -${BREAK}say("Hi").text`;
  for (const [source, reading] of [
    // The message starts below its sign, so `prose` is its style, wherever it stands and the interpolation closes.
    [`let r = (${deduction}.length)`, /"value":"prose"/u],
    [`let r = (${deduction}${BREAK}.length)`, /"value":"prose"/u],
    [same(`${deduction}.length`), /"value":"prose"/u],
    [same(`${deduction}.length${BREAK}`), /"value":"prose"/u],
    [same(`say "Hi",${BREAK}1 s *${BREAK}say("go").text.length${BREAK}`), /"operator":"\*"/u],
    // An operator goes on after the message, and not after its pacing.
    [`let r = (say "Hi", instant${BREAK}== first)`, /"left":\{"kind":"sayExpression"/u],
  ] as const) {
    const { program, diagnostics } = parse(source);
    assert.deepEqual(diagnostics, [], source);
    assert.match(shape(program), reading, source);
  }
});

test("an operator or a '.' may not start a line of a statement or an interpolation, also inside brackets", () => {
  for (const source of [
    `let total = score${BREAK}+ bonus`,
    `let total = score${BREAK}* bonus`,
    `if ready {\n    let total = score${BREAK}and bonus\n}`,
    `let t = (timer 5 s {\n    let total = score${BREAK}- bonus\n})`,
    `say name${BREAK}.trim()`,
    `let t = (timer 5 s {\n    say name${BREAK}.trim()\n})`,
  ]) {
    const first = parse(source).diagnostics[0];
    assert.equal(first?.span.start.offset, source.lastIndexOf(BREAK) + BREAK.length, source);
  }
  assert.deepEqual(diagnosticCodes(`let r = ("""\${a${BREAK}.length}""")`), ["TSP009"]);
});

test("'not' negates only the value after it, so it cannot continue a value on the next line", () => {
  assert.notDeepEqual(diagnosticCodes(`let r = (p${BREAK}not q)`), []);
  assert.notDeepEqual(diagnosticCodes(`let r = [p${BREAK}not q]`), []);
});

test("operators and properties that start continued lines inside brackets run like the one-line expressions", () => {
  const plan = compileValidPlan(
    [
      "let a = 7",
      "let b = 2",
      "let n: integer? = null",
      "let values = [",
      "    a",
      "        - b,",
      "    a",
      "        / b,",
      "    n",
      "        otherwise 3",
      "]",
      "say values.join()",
      "let checks = {",
      "    larger: a",
      "        > b",
      "        and b",
      "        >= 2",
      "}",
      "say checks.larger",
      "say max(a",
      "    % b, 0)",
      "let total = 0",
      "for i in (1",
      "    ..= 3) { total += i }",
      "say total",
      "let signs = [1, 2",
      "    -3]",
      "say signs",
      'let name = " ada "',
      "say (name",
      "    .trim()",
      "    .uppercase())",
      "let prose = 10",
      "let score = { loss: 2 }",
      "let lines = [say prose -score",
      '    .loss, 1 s, say("Next")]',
      "exit",
    ].join("\n"),
  );
  const result = firstStop(plan, { seed: 1 });
  // (at the second behind the deduction)
  assert.equal(result.status, "waiting");
  const texts = ["5, 3.5, 3", "true", "1", "6", "[1, -1]", "ADA", "-2"];
  assert.deepEqual(saidTexts(result.events), texts);
  // `prose` is the style of the deduction, though a variable has that name.
  const deduction = result.events.find((event) => event.kind === "say" && event.text === "-2");
  assert.ok(deduction?.kind === "say");
  assert.equal(deduction.presentation.kind, "prose");
});
