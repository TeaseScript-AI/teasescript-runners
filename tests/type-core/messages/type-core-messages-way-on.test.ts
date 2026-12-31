// What a creator reads about a sum of a date, a load's own `default: null` and a number where text is held: advice that
// is right for the value it names, and whose code the next compile takes (#8079).

import assert from "node:assert/strict";
import test from "node:test";
import { compileProject } from "../../../src/compiler.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { coreCheckResult } from "../../../src/type-inference/core/check-result/check-result.js";
import { SliceIndex } from "../../../src/type-inference/core/check-result/slice-index.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";

const errors = (source: string): string[] =>
  compileProject([{ path: "main.tease", source: `${source}\nexit` }])
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(({ message }) => message);

/** The script's one error. */
function error(source: string): string {
  const found = errors(source);
  assert.equal(found.length, 1, `${source}\n${found.join("\n")}`);
  return found[0]!;
}

/** Checks that the script's one error ends with the advice. */
function advises(source: string, advice: string): void {
  const message = error(source);
  assert.ok(message.endsWith(advice), `${source}\n${message}\nlacks: ${advice}`);
}

const MOMENTS =
  "let day = getDate()\nlet dinner = getDateTime()\nlet start = getAbsoluteDateTime()\n";

test("a sum of a date names the order, the unit or both, and its examples compile (V30 §35, #7879)", () => {
  const hours =
    "Write the date and time first and convert it, as in '(getDateTime().toAbsoluteDateTime() + 2 h).toDateTime()', or use calendar units to keep the clock time, as in 'getDateTime() + 1 calendar day'.";
  const rows: readonly (readonly [sum: string, advice: string])[] = [
    [
      "90 min + start",
      "Write the absolute date and time first, as in 'getAbsoluteDateTime() + 90 min'.",
    ],
    ["1 calendar day + day", "Write the date first, as in 'getDate() + 1 calendar day'."],
    [
      "1 calendar day + dinner",
      "Write the date and time first, as in 'getDateTime() + 1 calendar day'.",
    ],
    [
      "1 day + day",
      "Write the date first. A date moves only by calendar units, as in 'getDate() + 3 calendar days'.",
    ],
    ["2 h + dinner", hours],
    [
      "1 calendar day + start",
      "Write the absolute date and time first and convert it, as in '(getAbsoluteDateTime().toDateTime() + 1 calendar day).toAbsoluteDateTime()'.",
    ],
    ["day - 1.5", "A date moves only by calendar units, as in 'getDate() - 3 calendar days'."],
    [
      "dinner - 3",
      "convert the date and time for the sum, as in '(getDateTime().toAbsoluteDateTime() - 3 h).toDateTime()'.",
    ],
    ["start + 3", "Give the number a unit, as in 'getAbsoluteDateTime() + 3 h'."],
    [
      "3 + day",
      "Write the date first. A date moves only by calendar units, as in 'getDate() + 3 calendar days'.",
    ],
  ];
  for (const [sum, advice] of rows) {
    const source = `${MOMENTS}let r = ${sum}`;
    advises(source, advice);
    const examples = [...error(source).matchAll(/as in '([^']+)'/gu)].map(([, code]) => code!);
    assert.ok(examples.length > 0, sum);
    for (const code of examples) assert.deepEqual(errors(`let r = ${code}`), [], code);
  }
});

test("no order is advised where none makes the sum valid (V30 §35)", () => {
  for (const [sum, type] of [
    // (the target of `+=` cannot come second)
    ["let d = 90 min\nd += start", "is an absolute date and time."],
    ["let r = 2 h - start", "a duration and an absolute date and time."],
  ] as const)
    advises(`${MOMENTS}${sum}`, type);
});

test("a load's own 'default: null' is told the type with null, or a default of the type (V30 §28, #7877)", () => {
  const load = (type: string, value = "null"): string =>
    `let title: ${type} = load("title", default: ${value})`;
  const gives = "but 'default: null' gives null when nothing is saved under the key.";
  const rows: readonly (readonly [type: string, nullable: string, other: string])[] = [
    ["string", "string?", "text (string), such as 'default: \"\"'"],
    ["integer", "integer?", "a whole number (integer), such as 'default: 0'"],
    ["boolean", "boolean?", "true or false (boolean), such as 'default: false'"],
    ["string[]", "string[]?", "a list"],
    ["string | integer", "string | integer | null", "text (string) or a whole number (integer)"],
  ];
  for (const [type, nullable, other] of rows) {
    advises(
      load(type),
      `${gives} To allow null, declare 'title' as '${load(nullable)}'. Otherwise, give the load a default that is ${other}.`,
    );
    assert.deepEqual(errors(load(nullable)), []);
    const value = /'default: (.+)'$/u.exec(other)?.[1];
    if (value !== undefined) assert.deepEqual(errors(load(type, value)), []);
  }
  // (a later store's declaration, and a parameter's)
  const stored = 'title = load("title", default: null)';
  advises(
    `let title: string = "a"\n${stored}`,
    `${gives} To allow null, declare 'title' as 'let title: string? = "a"'. Otherwise, give the load a default that is text (string), such as 'default: ""'.`,
  );
  assert.ok(
    error(`function f(title: string) {\n${stored}\n}\nf("a")`).includes(
      "declare the parameter as 'title: string?'.",
    ),
  );
  // (the default alone where another load may declare the key without null, and no advice where none can be written)
  const born = 'global title: date = load("title", default: null)';
  advises(
    `say load("title", default: "")\n${load("string")}`,
    `${gives} Give the load a default that is text (string), such as 'default: ""'.`,
  );
  advises(`say load("title", default: getDate())\n${born}`, gives);
  // (no default where another load declares the key with null, nor for a value that no key holds)
  const [first] = errors(`let known: string? = load("title", default: null)\n${load("string")}`);
  for (const message of [first!, error(load("timer")), error(born)]) {
    assert.ok(message.includes("To allow null, declare 'title'"), message);
    assert.ok(!message.includes("give the load a default"), message);
  }
});

test("a load's advice is charged the work of the check it stands in for, so a work limit falls where it did (#8079)", () => {
  const source = 'let title: string = load("title", default: null)\nexit';
  const request = coreRequest([{ path: "main.tease", source }])!;
  const answers = analyseCore(request);
  coreCheckResult(answers, new SliceIndex(request.files.map((file) => file.program)), request);
  const { total } = answers.budget;
  // (the name of the value that the check would keep, chosen and charged once per program)
  answers.keptName("value");
  assert.equal(answers.budget.total, total);
});

test("a number where text is held is told the text and the union, where the union compiles (V30 §12, #7879)", () => {
  const text = "To show '10' as text, write '\"${10}\"'.";
  const union = 'let reward: string | integer = "a"';
  const parameter = (declared: string, value: string): string =>
    `function show(${declared}) {\nt = ${value}\nsay t\n}\nshow("a")`;
  advises(
    parameter("t", "10"),
    `${text} To allow both, declare the parameter as 't: string | integer'.`,
  );
  assert.deepEqual(errors(parameter("t: string | integer", "10")), []);
  // (a union that the route refuses, or may refuse for loads elsewhere, is not named: rulings 153290 and 155117)
  advises('global reward = "a"\nreward = 10', text);
  advises('let reward = "a"\nreward = 1.5', "To show '1.5' as text, write '\"${1.5}\"'.");
  // (nor one that the rest of the script refuses: a copy, any other read, or a load whose key it would declare)
  for (const read of [
    "let copy = reward",
    'reward += "b"',
    'global kept = reward, default: "b"',
    'if chance(50) { say "x" } else if [reward].length > 1 { say "y" }',
    'let ok = askBoolean(message: "${[reward].length}")',
    'let go = askForm("Go?", fields: { a: { text: reward, type: "integer", value: 1 } }, hint: reward)',
    'let ok = askBooleans(message: reward, texts: ["a"], prefill: [true])',
  ])
    advises(`let reward = "a"\nreward = 10\n${read}`, text);
  advises(parameter("t, u = t", "10"), text);
  const same = "function same(value) { return value }\n";
  advises(`${same}let reward = same(load("reward", default: "a"))\nreward = 10`, text);
  // (each mention that takes a union)
  const mentions =
    'if reward == 10 or reward != "b" or reward is string { say reward }\nsay "You get ${reward}."\n' +
    "let ok = askBoolean(message: reward, yesText: (reward))\nlet pic = askImage(hint: reward)";
  advises(
    `let reward = "a"\nreward = 10\n${mentions}`,
    `${text} To allow both, declare 'reward' as '${union}'.`,
  );
  assert.deepEqual(errors(`${union}\nreward = 10\n${mentions}`), []);
  // (a word that is spelled the same and reads nothing: a key, a property, an option of an ask, a label)
  const words =
    'let thing = { hint: 1 }\nlet go = askForm("Go?", fields: { hint: false }, hint: "${thing.hint}")\nlabel hint';
  const either = 'let hint: string | integer = "a"';
  advises(
    `let hint = "a"\nhint = 10\n${words}`,
    `${text} To allow both, declare 'hint' as '${either}'.`,
  );
  assert.deepEqual(errors(`${either}\nhint = 10\n${words}`), []);
});
