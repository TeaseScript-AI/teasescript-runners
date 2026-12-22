// Errors at a built-in's or an ask's argument (#3971), compared by code, site and sentence in four modes.

import assert from "node:assert/strict";
import baseTest from "node:test";
import { MODES, inMode, publishedRoute, type Mode } from "../../helpers/type-core-oracles.js";
import {
  OPTIONS,
  errorsAsToday,
  today,
} from "../../helpers/type-core/type-core-candidate-asks-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const ARGUMENT = "an argument that its built-in checks";
const OPERAND = "an operand its instruction does not take";

/** The route's answer in a mode (`publishedRoute`): its refusal, `what: text`, or each diagnostic `severity code «site»`. */
function routed(source: string, mode: Mode): string | string[] {
  const { diagnostics, outside, at } = inMode(mode, () =>
    publishedRoute([{ path: "main.tease", source }], OPTIONS.globals),
  );
  if (outside !== undefined) return `${outside}: ${source.slice(at!.start, at!.end)}`;
  return diagnosed(source, diagnostics);
}

function diagnosed(source: string, diagnostics: ReturnType<typeof today>["diagnostics"]): string[] {
  return diagnostics.map(
    ({ severity, code, span }) =>
      `${severity} ${code} «${source.slice(span.start.offset, span.end.offset)}»`,
  );
}
const errorsOf = (answer: string | string[]): string | string[] =>
  typeof answer === "string" ? answer : answer.filter((line) => line.startsWith("error"));

test("representative members of the closed list give today's errors where every value misfits, the sentence from the value", () => {
  for (const body of [
    // `takePhoto`'s `tags:` (V30 §41): a number, `null`, in dead code, a kind a type test proves, written texts
    "takePhoto(tags: 3)",
    "takePhoto(tags: null)",
    "if false {\n  takePhoto(tags: 3)\n}",
    "let v = hostValue\nif v is integer {\n  takePhoto(tags: v)\n}",
    'takePhoto(tags: ["a: 1", "b", "a: 2"])',
    'takePhoto(tags: ["bad!", "a: 1", "a: 2"])',
    // `askImage` (V30 §20), two misfits of one call; `askBooleans`' list written in place of a misfit element
    'let p = askImage("Q", allowSkip: null)',
    'let p = askImage("Q", types: null)',
    'let p = askImage("Q", allowCamera: 1, allowFile: "x")',
    'let n = 1\nlet r = askBooleans("Q?", texts: ["A"], prefill: [n])',
    // computed prefills of `askText` and `askInteger` (V30 §20); a number with today's note where a later store widens a
    // whole-number start (naming the stored value's line), and without it where the declaration decides `number` or no
    // whole number is widened
    'let t = 2\nlet r = askText("q", prefill: t)',
    'let n = 2.5\nlet r = askInteger("q", prefill: n)',
    'let n = 1\nn = 2.5\nlet r = askInteger("q", prefill: n)',
    'let n = 1\nn = 2.5\nn = 3.5\nlet r = askInteger("q", prefill: n)',
    'let n = 1\nn =\n  2.5\nlet r = askInteger("q", prefill: n)',
    'let n = 1\nn = (\n  2.5\n)\nlet r = askInteger("q", prefill: n)',
    'let n = 1.5\nn = 2.5\nlet r = askInteger("q", prefill: n)',
    'let n = null\nn = 2.5\nlet r = askInteger("q", prefill: n)',
    'let n: number = 1\nrepeat 3 {\n  n = 2.5\n  let r = askInteger("q", prefill: n)\n}',
    // the built-ins and conversions (V30 §4, §13), parenthesized
    'let s = "a"\nlet n = round(s)',
    "let n = toNumber(true)",
    "let n = toInteger(([1]))",
    'let v = decryptText(3, default: "", key: "k")',
    'let v = decryptText("x", default: "", key: 3)',
    // a written optional place holding `null`, read: the sentence names `null`, not the place's type
    "let s: number? = null\nlet r = round(s)",
    'let b: boolean? = null\nlet p = askImage("Q", allowCamera: b)',
    "let x: string[]? = null\ntakePhoto(tags: x)",
    'let x: string[]? = ["a"]\nx = null\ntakePhoto(tags: x)',
    'let s: boolean[]? = null\nlet r = askBooleans("Q?", texts: ["A"], prefill: s)',
    'let s: string? = null\nlet r = decryptText(s, default: "", key: "k")',
    // a dict written in place: the sentence names its elements
    "let p = askImage(dict{ a: 1 })",
    'let p = askImage("Q", hint: dict{ a: 1 })',
  ])
    errorsAsToday(`${body}\nexit\n`);
});

test("an operand of the closed list's positions keeps its refusal where a value may fit, a default stands in, or no rule makes the misfit a compile error", () => {
  for (const [body, refused] of [
    // (possibly `null`, ADR 0021 rule 1.9; a misfit only the place's written type shows)
    [
      'let a = askBooleans("Q?", texts: ["A", "B"], prefill: [true, false], cancel: "No")\nlet r = askBooleans("Q?", texts: ["A", "B"], prefill: a)',
      `${OPERAND}: a`,
    ],
    [
      'let t = "A"\nif hostValue == 1 {\n  t = null\n}\nlet r = askNumber("q", prefill: t)',
      `${OPERAND}: t`,
    ],
    ['let n: number = 2\nlet r = askInteger("q", prefill: n)', `${OPERAND}: n`],
    // (a kind some value of which runs, ruling 47614: text at the prefills where a blank one opens the field empty,
    // V30 §20, and a list read from a place, which may be empty, at every list position)
    ['let t = "2"\nlet r = askNumber("q", prefill: t)', `${OPERAND}: t`],
    ['let p = [1]\nlet r = askBooleans("Q?", texts: ["A"], prefill: p)', `${OPERAND}: p`],
    // (a conversion's `default:` itself: the call gives its default, ADR 0021 rule 7, V30 §13)
    ['let n = toInteger("1", default: "x")', `${ARGUMENT}: "x"`],
    // (a conversion's value beside a `default:` that may be outside data, whose `null` #3791 leaves open: today's error,
    // decision 55284 on #4943)
    ["let n = toInteger(true, default: hostValue)", `${ARGUMENT}: true`],
    // (a parameter's place, judged per call; a filter list of a form the row does not take, a `null` element beside a
    // text, the second after today's error at `allowCamera:`: a later operand the route refuses keeps the source refused)
    ["function f(p = true) {\n  let r = sqrt(p)\n}\nf()", `${ARGUMENT}: p`],
    ['let p = askImage("Q", types: ["jpg", null])', `${ARGUMENT}: ["jpg", null]`],
    [
      'let p = askImage("Q", allowCamera: 1, mime: ["text/plain", null])',
      `${ARGUMENT}: ["text/plain", null]`,
    ],
    // (an ask's position outside the closed list: a question)
    ['let r = askText([1], prefill: "a")', `${OPERAND}: [1]`],
    // (the analysis's own error inside the operand: one problem, one diagnostic)
    ['takePhoto(tags: ["a", 1])', `${ARGUMENT}: ["a", 1]`],
  ] as const) {
    const source = `${body}\nexit\n`;
    assert.equal(today(source).plan, null, source);
    for (const mode of MODES) assert.equal(routed(source, mode), refused, source);
  }
  // (`fromJson`'s text takes any value: one that is no text gives the default with no warning, V30 §13, 112406)
  for (const mode of MODES)
    assert.deepEqual(routed("let v = fromJson(3, default: 0)\nexit\n", mode), []);
  // (the same where today's checker plans, as it types `fromJson`'s value unknown, #4630)
  for (const [body, refused] of [
    ...["askNumber", "askInteger", "askBoolean"].map(
      (ask) =>
        [
          `let v = fromJson(hostValue, default: "fallback", files: false)\nlet q = ${ask}("q", prefill: v)`,
          `${OPERAND}: v`,
        ] as const,
    ),
    [
      "let xs = fromJson(hostValue, default: [1], files: false)\nlet picture = takePhoto(tags: xs)",
      `${ARGUMENT}: xs`,
    ],
  ] as const)
    for (const mode of MODES) assert.equal(routed(`${body}\nexit\n`, mode), refused, body);
});

test("the widening note names no line where the store is not proved the widening store (#4654)", () => {
  const source =
    'let a = 1\nlet n = a\nn = 3.5\na = 2.5\nlet p = askInteger("q", prefill: n)\nexit\n';
  const expected = [
    [
      "error",
      "TSV039",
      "The prefill of askInteger must be a whole number (integer), but 'n' holds a number. Round it with floor(...), round(...), or ceil(...).",
    ],
  ];
  const shown = ({ severity, code, message }: ReturnType<typeof today>["diagnostics"][number]) => [
    severity,
    code,
    message,
  ];
  assert.deepEqual(today(source).diagnostics.map(shown), expected);
  for (const mode of MODES) {
    const own = inMode(mode, () =>
      publishedRoute([{ path: "main.tease", source }], OPTIONS.globals),
    );
    assert.deepEqual(own.diagnostics.map(shown), expected, JSON.stringify(mode));
  }
});

test("the operand rule's certainty is the core's own: a proved kind errs at both, a guarded and tested read at neither", () => {
  const PROVED = "if hostValue is string {\n  @\n}\nexit\n";
  const GUARDED =
    "let x = hostValue\nif x is string {\n  if hostValue {\n    x = 4\n  }\n  @\n}\nexit\n";
  for (const mode of MODES) {
    assert.deepEqual(errorsOf(routed(PROVED.replace("@", "takePhoto(tags: hostValue)"), mode)), [
      "error TSV043 «hostValue»",
    ]);
    assert.deepEqual(errorsOf(routed(PROVED.replace("@", "let r = -hostValue"), mode)), [
      "error TSV043 «hostValue»",
    ]);
    assert.equal(routed(GUARDED.replace("@", "takePhoto(tags: x)"), mode), `${ARGUMENT}: x`);
    assert.deepEqual(errorsOf(routed(GUARDED.replace("@", "let r = -x"), mode)), []);
  }
});

test("a proved operand kind that the request cannot take gives its error at the operand (#3971)", () => {
  const host = "warning TSV043 «hostValue»";
  const property = "warning TSV043 «d.a»";
  for (const [body, expected] of [
    // Division by outside data gives a number (ADR 0021 rule 1.7), insufficient for askInteger (V30 §20).
    ["takePhoto(tags: 2 / hostValue)", ["error TSV043 «2 / hostValue»", host]],
    ['let r = askInteger("q", prefill: 2 / hostValue)', ["error TSV039 «2 / hostValue»", host]],
    // The default types fromJson (V30 §13) and the argument types the identity call (ADR 0021 rule 1.5).
    ["let v = fromJson(hostValue, default: 3)\ntakePhoto(tags: v)", ["error TSV043 «v»"]],
    ["function id(x) {\n  return x\n}\ntakePhoto(tags: id(3))", ["error TSV043 «id(3)»"]],
    [
      "let d = hostValue\nif d.a is integer {\n  takePhoto(tags: d.a)\n}",
      // The second warning repeats the property check inside the branch that established it (#6462).
      [property, property, "error TSV043 «d.a»"],
    ],
  ] as const) {
    const source = `${body}\nexit\n`;
    const current = today(source);
    assert.equal(current.plan, null, source);
    assert.deepEqual(diagnosed(source, current.diagnostics), expected, source);
    for (const mode of MODES) assert.deepEqual(routed(source, mode), expected, source);
  }
});
