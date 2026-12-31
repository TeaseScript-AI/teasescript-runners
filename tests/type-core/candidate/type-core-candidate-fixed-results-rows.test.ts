// The candidate route's fixed results (#3968), stand-alone rows: each answer stated beforehand from V30 and ADR 0021,
// in the four modes; the fixed results' table and products are in `type-core-candidate-fixed-results.test.ts`.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { PARKED_SENTENCE } from "../../../src/type-inference/core/check-result/parked-faults.js";
import {
  alignedCalls,
  answer,
  MAIN,
  sideDifferences,
  spanIn,
  type Answer,
  type Check,
  type Item,
} from "../../helpers/type-core-answer-pairs.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";

const GLOBALS = { globals: ["hostValue", "hostOther"] };

/** `source` on the route in each mode, which must agree. */
function inModes(source: string): Answer {
  const files = [{ path: MAIN, source }];
  const answers = HELD_MODES.map((mode) =>
    mode.run(() =>
      answer(() => compileProjectWithBackend(files, GLOBALS, CORE_BACKEND), files, true),
    ),
  );
  for (const [index, each] of answers.entries())
    assert.deepEqual(each, answers[0], `${HELD_MODES[index]!.name}: ${source}`);
  return answers[0]!;
}

const item = (
  severity: string,
  code: string,
  source: string,
  text: string,
  sentence: string,
): Item => ({ severity, code, ...spanIn(source, text), file: MAIN, sentence });

/** A `typeCheck` at `text`'s one place in `source`, as `planCheckList` gives it. */
const check = (source: string, text: string, type: string, place: string): Check => {
  const { start, end } = spanIn(source, text);
  return {
    field: "typeCheck",
    path: MAIN,
    line: source.slice(0, start).split("\n").length,
    offset: start,
    end,
    type,
    place,
  };
};

test("a fixed result answers by its kind where it meets its uses, in the four modes", () => {
  const rows: [string, (source: string) => Answer][] = [
    // E1 (ADR 0021 rules 1.7, 1.8): a use no value of the result's kind fits, after a receiver a branch may empty, errs
    [
      'let xs = ["t"]\nif hostValue is boolean { xs = [] }\nif xs[0].trim() { say "y" }\nexit\n',
      (s) => ({
        plan: false,
        items: [
          item(
            "error",
            "TSV043",
            s,
            "xs[0].trim()",
            "A condition must be true or false (boolean), but 'xs[0].trim()' is text (string). Compare it instead.",
          ),
        ],
        checks: [],
      }),
    ],
    [
      'let xs = ["t"]\nif hostValue is boolean { xs = [] }\nlet r = [1][xs[0].uppercase()]\nexit\n',
      (s) => ({
        plan: false,
        items: [
          item(
            "error",
            "TSV043",
            s,
            "xs[0].uppercase()",
            "A list index must be a whole number (integer), but 'xs[0].uppercase()' is text (string). Use a whole number here.",
          ),
        ],
        checks: [],
      }),
    ],
    [
      'let r = "x".repeat(hostValue.substring(0, 1))\nexit\n',
      (s) => ({
        plan: false,
        items: [
          item(
            "warning",
            "TSV043",
            s,
            "hostValue.substring(0, 1)",
            "'hostValue' may not have method 'substring' here. If it does not, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
          ),
          item(
            "error",
            "TSV043",
            s,
            "hostValue.substring(0, 1)",
            "repeat() needs a whole number (integer) for 'count', but 'hostValue.substring(0, 1)' is text (string). Convert the text with the toInteger function.",
          ),
        ],
        checks: [],
      }),
    ],
    // E3 (rules 1.1, 1.7): the result decides its place; an outside store there, later or earlier, owes its check
    [
      "if hostValue is string {\n  let x = hostValue.substring(0, 1)\n  x = hostOther\n}\nexit\n",
      (s) => ({
        plan: true,
        items: [
          item(
            "warning",
            "TSV041",
            s,
            "hostOther",
            "'x' holds text (string) since line 2, but 'hostOther' may be a value of another type here. If it is, the Tease stops with an error at this line. Check 'hostOther' first, as in 'if hostOther is string { x = hostOther }'. 'hostOther' comes from outside the script, so its type is known only when the script runs.",
          ),
        ],
        checks: [check(s, "x = hostOther", "string", "'x'")],
      }),
    ],
    [
      "let r = hostOther\nr = hostValue.substring(0, 1)\nsay r\nexit\n",
      (s) => ({
        plan: true,
        items: [
          item(
            "warning",
            "TSV041",
            s,
            "hostOther",
            "'r' holds text (string) because of line 2, but 'hostOther' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostOther' is text (string) first.",
          ),
          item(
            "warning",
            "TSV043",
            s,
            "hostValue.substring(0, 1)",
            "'hostValue' may not have method 'substring' here. If it does not, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
          ),
        ],
        checks: [check(s, "let r = hostOther", "string", "'r'")],
      }),
    ],
    // E4 (#4000): a typed place the result fills keeps no check; the method's own receiver warning stays
    [
      "let r: string = hostValue.substring(0, 1)\nexit\n",
      (s) => ({
        plan: true,
        items: [
          item(
            "warning",
            "TSV043",
            s,
            "hostValue.substring(0, 1)",
            "'hostValue' may not have method 'substring' here. If it does not, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
          ),
        ],
        checks: [],
      }),
    ],
    [
      "function use(s: string) {\n  say s\n}\nuse(hostValue.substring(0, 1))\nexit\n",
      (s) => ({
        plan: true,
        items: [
          item(
            "warning",
            "TSV043",
            s,
            "hostValue.substring(0, 1)",
            "'hostValue' may not have method 'substring' here. If it does not, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
          ),
        ],
        checks: [],
      }),
    ],
    [
      "function use(s: string = hostValue.substring(0, 1)) {\n  say s\n}\nuse()\nexit\n",
      (s) => ({
        plan: true,
        items: [
          item(
            "warning",
            "TSV043",
            s,
            "hostValue.substring(0, 1)",
            "'hostValue' may not have method 'substring' here. If it does not, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
          ),
        ],
        checks: [],
      }),
    ],
    [
      "function read: string {\n  return hostValue.substring(0, 1)\n}\nsay read()\nexit\n",
      (s) => ({
        plan: true,
        items: [
          item(
            "warning",
            "TSV043",
            s,
            "hostValue.substring(0, 1)",
            "'hostValue' may not have method 'substring' here. If it does not, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
          ),
        ],
        checks: [],
      }),
    ],
    // (E7, a fixed result of another kind at a written function boundary: `BOUNDARIES` below, on both sides)
    // E8: a use the result's kind fits keeps only the method's own receiver warning
    [
      "let r = hostValue.substring(0, 1).trim()\nexit\n",
      (s) => ({
        plan: true,
        items: [
          item(
            "warning",
            "TSV043",
            s,
            "hostValue.substring(0, 1)",
            "'hostValue' may not have method 'substring' here. If it does not, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
          ),
        ],
        checks: [],
      }),
    ],
    [
      'if hostValue.matches(/a/) { say "match" }\nexit\n',
      (s) => ({
        plan: true,
        items: [
          item(
            "warning",
            "TSV043",
            s,
            "hostValue.matches(/a/)",
            "'hostValue' may not have method 'matches' here. If it does not, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
          ),
        ],
        checks: [],
      }),
    ],
    // E9 (#2686): a V30-valid place decided through an untyped parameter of a function with one call, which its call's
    // environment answers (#2768 step 3a): the place's own warning and check
    [
      'function use(s) {\n  let r = hostOther\n  r = s\n  say r\n}\nlet xs = ["abc"]\nif hostOther is boolean { xs = [] }\nuse(xs[0].substring(0, 1))\nexit\n',
      (s) => ({
        plan: true,
        items: [item("warning", "TSV041", s, "r = «hostOther»", HOST_OTHER)],
        checks: [check(s, "«let r = hostOther»", "string", "'r'")],
      }),
    ],
    // F4: a fixed method's own argument keeps its diagnostic inside the call: an argument of another kind errs, an
    // outside one warns beside the receiver's own warning (V30 §8, rule 1.7)
    [
      'let r = "abc".substring(true, 1)\nexit\n',
      (s) => ({
        plan: false,
        items: [
          item(
            "error",
            "TSV043",
            s,
            "true",
            "substring() needs a whole number (integer) for 'start', but 'true' is true or false (boolean).",
          ),
        ],
        checks: [],
      }),
    ],
    [
      "let r = hostValue.substring(hostValue, 1)\nexit\n",
      (s) => ({
        plan: true,
        items: [
          item(
            "warning",
            "TSV043",
            s,
            "hostValue.substring(hostValue, 1)",
            "'hostValue' may not have method 'substring' here. If it does not, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
          ),
          item(
            "warning",
            "TSV043",
            s,
            "substring(«hostValue», 1)",
            "substring() needs a whole number (integer) for 'start', but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is a whole number (integer) first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
          ),
        ],
        checks: [],
      }),
    ],
    // a dict's and a list's methods; and controls: a result of two kinds, a known receiver without the method
    [
      'function use(xs: dict) {\n  let r: boolean = xs.contains("a")\n  say r\n}\nexit\n',
      () => ({ plan: true, items: [], checks: [] }),
    ],
    [
      "let ys = [[1, 2]]\nif hostValue is boolean { ys = [] }\nlet r: string = ys[0].contains(2)\nexit\n",
      (s) => ({
        plan: false,
        items: [
          item(
            "error",
            "TSV041",
            s,
            "ys[0].contains(2)",
            "'r' is declared as text (string), so it cannot take true or false (boolean). To show the value as text, put it in a text. To keep different types in one variable, list them where you declare it, as in 'let answer: string | boolean = \"yes\"'. If a use needs just one type, keep the other values in a separate variable.",
          ),
        ],
        checks: [],
      }),
    ],
    [
      "let ys = [[1, 2]]\nif hostValue is boolean { ys = [] }\nlet r: string = ys[0].count(2)\nexit\n",
      (s) => ({
        plan: false,
        items: [
          item(
            "error",
            "TSV041",
            s,
            "ys[0].count(2)",
            "'r' is declared as text (string), so it cannot take a whole number (integer). To show the value as text, put it in a text. To keep different types in one variable, list them where you declare it, as in 'let answer: string | integer = \"yes\"'. If a use needs just one type, keep the other values in a separate variable.",
          ),
        ],
        checks: [],
      }),
    ],
    [
      'let r: integer = hostValue.indexOf("a")\nexit\n',
      (s) => ({
        plan: false,
        items: [
          item(
            "error",
            "TSV041",
            s,
            'hostValue.indexOf("a")',
            "'hostValue.indexOf(\"a\")' must be checked for null before it is used here: 'indexOf' on line 1 can give null. Keep the value in a new variable and check that it is not null first, or give a fallback of the same type with 'otherwise'.",
          ),
          item(
            "warning",
            "TSV043",
            s,
            'hostValue.indexOf("a")',
            "'hostValue' may not have method 'indexOf' here. If it does not, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
          ),
        ],
        checks: [],
      }),
    ],
    [
      "let r = getDate().trim()\nexit\n",
      (s) => ({
        plan: false,
        items: [
          item(
            "error",
            "TSV043",
            s,
            "getDate().trim()",
            "A date has no method 'trim', so 'getDate().trim()' cannot be used. Convert the value to text first with the toString function.",
          ),
        ],
        checks: [],
      }),
    ],
  ];
  const failures = rows.flatMap(([source, expected]) =>
    sideDifferences("candidate", expected(source), inModes(source)).map(
      (each) => `${source}\n${each}`,
    ),
  );
  assert.deepEqual(failures, []);
});

const RETURNED = "'read' returns integer, so it cannot return text (string).";
/** The warning at a place an untyped parameter decides as text, beside its earlier outside store. */
const HOST_OTHER =
  "'r' holds text (string) because of line 3, but 'hostOther' may be a value of another type here. If it is, the " +
  "Tease stops with an error at this line. Check that 'hostOther' is text (string) first.";
const TAKEN =
  "'use' takes 'n' as a whole number (integer), so it cannot take text (string). To allow both, declare the " +
  "parameter as 'n: integer | string'.";
/**
 * Today's default sentence with the route's fix, as `call`, the default, decides: today's writes the default as `...`,
 * which does not compile (#4016's ruling 55764 (c)).
 */
const DEFAULTED = (call: string, side: Side): string =>
  "Parameter 'n' is declared as integer, so it cannot default to text (string). To allow both, declare the parameter" +
  (side === "control"
    ? ` as 'n: integer | string = ${call}'.`
    : " 'n' with the type 'integer | string'.");
type Side = "control" | "method";
/** The method's receiver check, where the call can run (r4-463: the receiver keeps its member check). */
const SUBSTRING =
  "'hostValue' may not have method 'substring' here. If it does not, the Tease stops with an error at this line. " +
  "'hostValue' comes from outside the script, so its type is known only when the script runs.";

/**
 * Each template, and at the call the error's sentence and whether the call can run, `parked` where ADR 0021 rule 1.11's
 * list says it cannot (its error a warning, and the script plans), else the refused place.
 */
const BOUNDARIES: readonly (readonly [
  string,
  string,
  (
    | {
        readonly sentence: string | ((call: string, side: Side) => string);
        readonly runs: boolean;
        readonly parked?: true;
      }
    | "r = «hostOther»"
  ),
])[] = [
  [
    "a returned value",
    "function read: integer {\n  return C\n}\nlet r = read()\nexit\n",
    { sentence: RETURNED, runs: true },
  ],
  [
    "a returned value after an unconditional exit",
    "function read: integer {\n  exit\n  return C\n}\nexit\n",
    { sentence: RETURNED, runs: false, parked: true },
  ],
  [
    "a positional argument",
    'function use(n: integer) {\n  say "${n}"\n}\nuse(C)\nexit\n',
    { sentence: TAKEN, runs: true },
  ],
  [
    "a named argument",
    'function use(n: integer) {\n  say "${n}"\n}\nuse(n: C)\nexit\n',
    { sentence: TAKEN, runs: true },
  ],
  [
    "a default the call supplies",
    'function use(n: integer = C) {\n  say "${n}"\n}\nuse(9)\nexit\n',
    { sentence: DEFAULTED, runs: false },
  ],
  [
    "a default invoked",
    'function use(n: integer = C) {\n  say "${n}"\n}\nuse()\nexit\n',
    { sentence: DEFAULTED, runs: true },
  ],
  [
    "a default unused",
    'function use(n: integer = C) {\n  say "${n}"\n}\nexit\n',
    { sentence: DEFAULTED, runs: true },
  ],
  [
    "a place an untyped parameter decides",
    "function use(s) {\n  let r = hostOther\n  r = s\n  say r\n}\nuse(C)\nexit\n",
    "r = «hostOther»",
  ],
];

// On both sides of one template: a fixed result of another kind at a written function boundary is an error (V30 §§11,
// 17; r4-463), which the route gives at it with today's sentence and fix, the constant-kind control alike (#4016's
// ruling 55773); a place an untyped parameter of the one call decides keeps its earlier outside store's warning and
// check on both sides, the call's environment answering it (#2768 step 3a).
test("a fixed result at a written function boundary is today's error, and a place an untyped parameter decides warns and is checked, on both sides of one template, in the four modes", () => {
  const failures: string[] = [];
  for (const [label, template, where] of BOUNDARIES) {
    const fixture = alignedCalls(template, "toString(3)", "hostValue.substring(0, 1)");
    for (const side of ["control", "method"] as const) {
      const source = fixture[side];
      const at = { ...fixture.at, file: MAIN };
      const call = source.slice(at.start, at.end);
      const expected: Answer =
        typeof where === "string"
          ? {
              plan: true,
              items: [
                item("warning", "TSV041", source, where, HOST_OTHER),
                ...(side === "method"
                  ? [{ severity: "warning", code: "TSV043", ...at, sentence: SUBSTRING }]
                  : []),
              ],
              checks: [check(source, "«let r = hostOther»", "string", "'r'")],
            }
          : {
              plan: where.parked === true,
              items: [
                {
                  severity: where.parked === true ? "warning" : "error",
                  code: "TSV041",
                  ...at,
                  sentence:
                    (typeof where.sentence === "string"
                      ? where.sentence
                      : where.sentence(call, side)) +
                    (where.parked === true ? ` ${PARKED_SENTENCE}` : ""),
                },
                ...(side === "method" && where.runs
                  ? [{ severity: "warning", code: "TSV043", ...at, sentence: SUBSTRING }]
                  : []),
              ],
            };
      failures.push(
        ...sideDifferences(`${label}, ${side}`, expected, inModes(source)).map(
          (each) => `${source}\n${each}`,
        ),
      );
    }
  }
  assert.deepEqual(failures, []);
});

const HANDLE =
  "'h' may be a message handle here. If it is, the Tease stops with an error at this line. Message handles have no method 'toSeconds'. Use remove(), or change the message with its text property. This line never runs.";

test("the route's answers for an argument, a receiver without the method, a read below the result and a written reference receiver, in the four modes", () => {
  const rows: [string, (source: string) => Answer][] = [
    // (ADR 0021 rule 1.8: a known kind without the method)
    [
      "let r = getDate().toSeconds()\nexit\n",
      (s) => ({
        plan: false,
        items: [
          item(
            "error",
            "TSV043",
            s,
            "getDate().toSeconds()",
            "A date has no method 'toSeconds', so 'getDate().toSeconds()' cannot be used.",
          ),
        ],
        checks: [],
      }),
    ],
    // (a read below a method's result into a typed store: the read's own error alone, as the call gives a fresh value
    // at its result's root only; text has no elements, V30 §8)
    [
      "let r: integer = getDateTime().toISO()[0]\nexit\n",
      (s) => ({
        plan: false,
        items: [
          item(
            "error",
            "TSV043",
            s,
            "getDateTime().toISO()[0]",
            "Text (string) has no elements, so 'getDateTime().toISO()[0]' cannot be used.",
          ),
        ],
        checks: [],
      }),
    ],
    // (a written handle receiver without the method: its kind's sentence, a warning in a function no run calls (ADR 0021
    // rule 1.8, r4-489); its result's kind decides the default's misfit, a warning there too (rule 1.11), and the later
    // store's check on the contract's side)
    [
      'function read(h: messageHandle): integer {\n  let xs = [h.toSeconds()]\n  return xs.get(0, default: "wrong")\n}\nexit\n',
      (s) => ({
        plan: true,
        items: [
          item("warning", "TSV043", s, "h.toSeconds()", HANDLE),
          item(
            "warning",
            "TSV041",
            s,
            '"wrong"',
            `The default '"wrong"' is text (string), but the value it stands in for is a number. Use null or a value of that type instead. ${PARKED_SENTENCE}`,
          ),
        ],
        checks: [],
      }),
    ],
    [
      "function read(h: messageHandle): integer {\n  let saved = h.toSeconds()\n  saved = hostOther\n  return saved\n}\nexit\n",
      (s) => ({
        plan: true,
        items: [
          item("warning", "TSV043", s, "h.toSeconds()", HANDLE),
          item(
            "warning",
            "TSV041",
            s,
            "= «hostOther»",
            "'saved' holds a whole number (integer) since line 2, but 'hostOther' may be a value of another type here. If it is, the Tease stops with an error at this line. Check 'hostOther' first, as in 'if hostOther is integer { saved = hostOther }'. 'hostOther' comes from outside the script, so its type is known only when the script runs.",
          ),
          item(
            "warning",
            "TSV041",
            s,
            "return «saved»",
            "'read()' is declared as a whole number (integer), but 'saved' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'saved' is a whole number (integer) first. 'saved' comes from outside the script, so its type is known only when the script runs.",
          ),
        ],
        checks: [
          check(s, "saved = hostOther", "integer", "'saved'"),
          check(s, "return saved", "integer", "the result of 'read'"),
        ],
      }),
    ],
  ];
  const failures = rows.flatMap(([source, expected]) =>
    sideDifferences("candidate", expected(source), inModes(source)).map(
      (each) => `${source}\n${each}`,
    ),
  );
  assert.deepEqual(failures, []);
  // (V30 §35: no method takes an argument, so such a call has no plan, whether the screen refuses it (#3971) or the
  // route errs)
  const argument = inModes("let r = getDateTime().toISO(1)\nexit\n");
  assert.ok("refused" in argument || !argument.plan);
});
