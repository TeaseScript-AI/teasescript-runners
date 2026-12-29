import assert from "node:assert/strict";
import test from "node:test";

import type { CompilationResult } from "../../../src/compiler.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  candidate,
  insideSlice,
  runWith,
} from "../../helpers/type-core/type-core-candidate-setup.js";

// #5691: a kind outside a lifted operand's domain that reaches it only through an untyped parameter's answer over all
// calls, or under a test the analysis does not follow there, is no kind the checker proves (V30 "Compile errors,
// warnings, and checks when the script runs": an error only where it proves the run): the operand plans with the
// warning and its check when the script runs. A kind the script's own code brings, or its test proves, stays held.

/** The answer a deciding case expects, written from V30 before the run. */
type Expected =
  | {
      readonly plans: true;
      /** The text of the operand the warning stands at. */
      readonly warnsAt: string;
      /**
       * Its warnings there: one where not given; none (`0`) where V30 asks none; at most one where V30 asks none but
       * phase 1 lets it warn, as the checker does not prove the kind there.
       */
      readonly warnings?: 0 | "at most one";
      /** Its one warning's code, and the text right before the operand that warning stands at, where the case names it. */
      readonly code?: { readonly code: string; readonly after: string };
      /** Whether a run that says the ask's question `N?` ends waiting at its input. */
      readonly opens?: true;
      /** Per host value, what the run says, or its fault's code at the text it stands at. */
      readonly runs: readonly (readonly [
        SerializableRuntimeValue,
        readonly string[] | readonly [string, string],
      ])[];
    }
  | { readonly plans: false };

/** `pick`: its `whenMissing` default `null` is only a call's that leaves it out. */
const PICK =
  "function pick(v, whenMissing = null) {\n  if v == null {\n    return whenMissing\n  }\n  return v\n}\n";

const CASES: readonly (readonly [string, string, Expected])[] = [
  [
    // (the default `null` is only another call's: this call gives `whenMissing`)
    "a null only another call of an untyped function brings, at toInteger",
    `${PICK}say "\${toInteger(pick(hostValue, "3"))}"\nexit\n`,
    {
      plans: true,
      warnsAt: 'pick(hostValue, "3")',
      runs: [
        ["7", ["7"]],
        [null, ["3"]],
        [true, ["TSR058", "toInteger("]],
      ],
    },
  ],
  [
    // (V30 §13: a proved `default:` gives the conversion's answer where the value does not convert; no warning)
    "the same beside a proved default plans without a warning, at toInteger",
    `${PICK}say "\${toInteger(pick(hostValue, "3"), default: 10)}"\nexit\n`,
    {
      plans: true,
      warnsAt: 'pick(hostValue, "3")',
      warnings: 0,
      runs: [
        ["7.2", ["7"]],
        [true, ["10"]],
      ],
    },
  ],
  [
    "the same beside a proved default plans without a warning, at toNumber",
    `${PICK}say "\${toNumber(pick(hostValue, "3"), default: 10.5)}"\nexit\n`,
    {
      plans: true,
      warnsAt: 'pick(hostValue, "3")',
      warnings: 0,
      runs: [
        ["7.2", ["7.2"]],
        [true, ["10.5"]],
      ],
    },
  ],
  [
    // (V30 §13: beside a `default:` a value that does not convert gives it, so the value gets no warning; the row admitted
    // an outside value there before its position was lifted)
    "an outside value beside an unproved default plans as before, at toInteger",
    'say "${toInteger([hostValue][0], default: hostValue)}"\nexit\n',
    { plans: true, warnsAt: "[hostValue][0]", warnings: 0, runs: [["7", ["7"]]] },
  ],
  [
    "a null only another call of an untyped function brings, at round",
    `${PICK}say "\${round(pick(hostValue, 3))}"\nexit\n`,
    {
      plans: true,
      warnsAt: "pick(hostValue, 3)",
      runs: [
        [2.5, ["3"]],
        [null, ["3"]],
        [true, ["TSV043", "round("]],
      ],
    },
  ],
  [
    // (V30 §12: the function's result may be null at this call, which `toInteger` does not convert)
    "a null the untyped function's own return brings stays held, at toInteger",
    'function pick(v) {\n  if v == 1 {\n    return null\n  }\n  return "2"\n}\nsay "${toInteger(pick(hostValue))}"\nexit\n',
    { plans: false },
  ],
  // (V30 §§12, 13, 20: a quotient is a `number`, also a whole one, and a whole number alone is taken there: a compile
  // error, which the run's check of wholeness does not stand for; ruling 85907)
  [
    "an operator's number from an untyped parameter stays held, at askInteger's prefill",
    'function f(v) {\n  let r = askInteger "N?", prefill: (v / 1)\n}\nf(2)\nexit\n',
    { plans: false },
  ],
  [
    "an operator's number from an untyped parameter stays held, at an integer form field",
    'function f(v) {\n  let r = askForm("N?", fields: { n: { type: "integer", value: (v / 1) } })\n}\nf(2)\nexit\n',
    { plans: false },
  ],
  [
    "an operator's number from an untyped parameter stays held, at pow's exponent beside a negative base",
    'function f(v) {\n  say "${pow(-8, v / 1)}"\n}\nf(hostValue)\nexit\n',
    { plans: false },
  ],
  [
    "its conversion plans, at askInteger's prefill",
    'function f(v) {\n  let r = askInteger "N?", prefill: toInteger(v / 1)\n}\nf(2)\nexit\n',
    { plans: true, warnsAt: "toInteger(v / 1)", warnings: "at most one", runs: [] },
  ],
  [
    "its conversion plans, at an integer form field",
    'function f(v) {\n  let r = askForm("N?", fields: { n: { type: "integer", value: toInteger(v / 1) } })\n}\nf(2)\nexit\n',
    { plans: true, warnsAt: "toInteger(v / 1)", warnings: "at most one", runs: [] },
  ],
  [
    "its conversion plans, at pow's exponent beside a negative base",
    'function f(v) {\n  say "${pow(-8, toInteger(v / 1))}"\n}\nf(hostValue)\nexit\n',
    { plans: true, warnsAt: "toInteger(v / 1)", warnings: "at most one", runs: [[2, ["64"]]] },
  ],
  [
    // (V30 §12: `values = answers` under `answers != null` stores no `null`; the warning stands where the analysis does
    // not follow the test to the later read, V30 "Compile errors, warnings, and checks when the script runs")
    "a store under a null test brings no null, at askBooleans' prefill",
    'let values = [hostValue == true]\nlet answers: boolean[]? = askBooleans "Which?", texts: ["a"], prefill: values, cancel: "No"\nif answers != null {\n  values = answers\n}\nlet again: boolean[]? = askBooleans "Again?", texts: ["a"], prefill: values, cancel: "No"\nexit\n',
    { plans: true, warnsAt: "values", warnings: "at most one", runs: [] },
  ],
  [
    "a copy under a null test brings no null, at round",
    'let n = 2\nif hostValue == true {\n  n = null\n}\nif n != null {\n  let m = n\n  say "${round(m)}"\n}\nexit\n',
    {
      plans: true,
      warnsAt: "m",
      warnings: "at most one",
      runs: [
        [false, ["2"]],
        [true, []],
      ],
    },
  ],
  [
    // (V30 §18: under `n == null` the value is `null`, which `round` does not take)
    "a null its test proves stays held, at round",
    'let n: integer? = hostValue\nif n == null {\n  say "${round(n)}"\n}\nexit\n',
    { plans: false },
  ],
  // (V30 §12: "a type test such as `if n is integer` narrows the place; an assignment does not": a test of the read's own
  // variable, decision 88964 on #5691. V30 asks no warning, but phase 1 keeps the prefill's run check, as the row
  // proves a whole number by its form: the run opens the input, its question said)
  [
    "a read a type test proves takes none of its place's other kinds, at askInteger's prefill",
    'function askWhole(start) {\n  if start is integer {\n    return askInteger "N?", prefill: start\n  }\n  return askInteger "Other?"\n}\nlet total: number = 2.5\nlet a = askWhole(hostValue)\nlet b = askWhole(total)\nexit\n',
    {
      plans: true,
      warnsAt: "start",
      code: { code: "TSV078", after: "prefill: " },
      opens: true,
      runs: [[2, ["N?"]]],
    },
  ],
  [
    "a written number a type test proves whole, at askInteger's prefill",
    'let n: number = 2\nif hostValue == true {\n  n = 2.5\n}\nif n is integer {\n  let a = askInteger "N?", prefill: n\n}\nexit\n',
    {
      plans: true,
      warnsAt: "n",
      code: { code: "TSV078", after: "prefill: " },
      opens: true,
      runs: [
        [false, ["N?"]],
        [true, []],
      ],
    },
  ],
  [
    "a copy a test of its own variable proves whole, at askInteger's prefill",
    'let original: number = 2\nif original is integer {\n  let saved: number = original\n  if saved is integer {\n    let answer = askInteger "N?", prefill: saved\n  }\n}\nexit\n',
    {
      plans: true,
      warnsAt: "saved",
      code: { code: "TSV078", after: "prefill: " },
      opens: true,
      runs: [[null, ["N?"]]],
    },
  ],
  [
    "a copy its own variable's test of another kind does not prove whole stays held, at askInteger's prefill",
    'let original: number = 2\nif original is integer {\n  let saved: number = original\n  if saved is number {\n    let answer = askInteger "N?", prefill: saved\n  }\n}\nexit\n',
    { plans: false },
  ],
  [
    "a copy stored after its own variable's test stays held, at askInteger's prefill",
    'let original: number = 2\nlet saved: number = 1.5\nif original is integer {\n  if saved is integer {\n    saved = original\n    let answer = askInteger "N?", prefill: saved\n  }\n}\nexit\n',
    { plans: false },
  ],
  [
    "a call that stores into the tested variable keeps it held, at askInteger's prefill",
    'let current: number = 2\nfunction reset() {\n  current = 2.5\n}\nif current is integer {\n  reset()\n  let answer = askInteger "N?", prefill: current\n}\nexit\n',
    { plans: false },
  ],
  // (a test of another variable, or of another kind, proves nothing of the read's own: a `number` place, a compile error)
  [
    "a tested integer copied by its declaration into a written number stays held, at askInteger's prefill",
    'let original: number = 2\nif original is integer {\n  let saved: number = original\n  let answer = askInteger "N?", prefill: saved\n}\nexit\n',
    { plans: false },
  ],
  [
    "a tested integer copied by its declaration into a written number stays held, at an integer form field",
    'let original: number = 2\nif original is integer {\n  let saved: number = original\n  let answer = askForm("N?", fields: { n: { type: "integer", value: saved } })\n}\nexit\n',
    { plans: false },
  ],
  [
    "a tested integer copied by a later assignment into a written number stays held, at askInteger's prefill",
    'let original: number = 2\nif original is integer {\n  let saved: number = 1.5\n  saved = original\n  let answer = askInteger "N?", prefill: saved\n}\nexit\n',
    { plans: false },
  ],
  [
    // (V30 §12: a `number`, also a whole one, is a compile error where a whole number alone is taken)
    "a written number no test proves stays held, at askInteger's prefill",
    'let n: number = 2\nlet a = askInteger "N?", prefill: n\nexit\n',
    { plans: false },
  ],
  [
    // (an assignment does not narrow a `number` to `integer`, V30 §13)
    "a number stored after the test stays held, at askInteger's prefill",
    'function half(v) {\n  if v is integer {\n    v = v / 2\n    return askInteger "N?", prefill: v\n  }\n  return 0\n}\nlet a = half(hostValue)\nexit\n',
    { plans: false },
  ],
  // (an untyped parameter only calls' arguments write: its read is judged by its items, which carry every call's kinds
  // with their marks, though the checker does not prove which call's kind reaches it; at the call that provably does
  // not fit V30 §11 asks the error, #2720, which the base refused: phase 1 warns and checks)
  [
    "a kind only another call's argument decides an untyped parameter's place with, at round",
    'function shown(amount) {\n  say "${round(amount)}"\n}\nshown(hostValue)\nif hostValue == 0 {\n  shown("3")\n}\nexit\n',
    {
      plans: true,
      warnsAt: "amount",
      runs: [
        [2.5, ["3"]],
        [0, ["TSV043", "round("]],
      ],
    },
  ],
  [
    "a kind the function's own store brings to its parameter stays held, at round",
    'function shown(amount) {\n  if amount == 0 {\n    amount = "3"\n  }\n  say "${round(amount)}"\n}\nshown(hostValue)\nexit\n',
    { plans: false },
  ],
  [
    // (a written type that leaves parts open marks its read too, `placeMarked`; V30 §13: `round` takes no object)
    "a written object parameter stays held, at round",
    'function show(value: object) {\n  say "${round(value)}"\n}\nshow({ flag: true })\nexit\n',
    { plans: false },
  ],
  [
    "a loop variable's kind an argument brings stays held, at round",
    'function shown(amounts) {\n  for amount in amounts {\n    say "${round(amount)}"\n  }\n}\nshown([hostValue])\nif hostValue == 0 {\n  shown(["3"])\n}\nexit\n',
    { plans: false },
  ],
  // (where a whole number alone is taken, the run cannot tell a whole `number` from an `integer`: ruling 85907's fallback)
  ...[
    ["askInteger's prefill", 'let r = askInteger "N?", prefill: value'],
    ["pow's exponent beside a negative base", 'say "${pow(-8, value)}"'],
  ].map(([at, use]): readonly [string, string, Expected] => [
    `an argument-only parameter tested not text stays held, at ${at}`,
    `function f(value) {\n  if value is not string {\n    ${use}\n  }\n}\nf(hostValue)\nf("3")\nexit\n`,
    { plans: false },
  ]),
];

/** The case's warnings, as `CODE@text`, and its errors, by code. */
function diagnosticsOf(result: CompilationResult, source: string): string[] {
  return result.diagnostics.map(
    (d) => `${d.severity} ${d.code}@${source.slice(d.span.start.offset, d.span.end.offset)}`,
  );
}

/**
 * The default family at `toInteger` and `toNumber`, V30 §13: a default of the result type (a whole number a `number`
 * too) fits, any other is an error; an unproved one keeps the base's gate beside a lifted value (55284 on #4943). Each:
 * its declaration, the conversions it fits, what a run that uses it says. (`null`, which V30 allows, is #6030's.)
 */
const DEFAULTS: readonly (readonly [string, string, string, readonly string[], string])[] = [
  ["an integer", "", "19", ["toInteger", "toNumber"], "19"],
  ["a fraction", "", "19.5", ["toNumber"], "19.5"],
  ["a text", "", '"x"', [], ""],
  ["a boolean", "", "true", [], ""],
  ["a written integer", "let given: integer = 19\n", "given", ["toInteger", "toNumber"], "19"],
  ["a written number", "let given: number = 19.5\n", "given", ["toNumber"], "19.5"],
  [
    "a call whose result is written integer",
    "function given(n): integer {\n  return n\n}\n",
    "given(19)",
    ["toInteger", "toNumber"],
    "19",
  ],
  ["an unknown", "", "hostValue", [], ""],
];

/** Each default crossed with both conversions, beside a lifted value and beside one the row admitted before. */
function defaultFamily(): (readonly [string, string, Expected])[] {
  return DEFAULTS.flatMap(([what, declaration, fallback, fits, shows]) =>
    ["toInteger", "toNumber"].flatMap((name) =>
      [
        ["a lifted value", 'pick(hostValue, "3")'],
        ["a value admitted before", "[hostValue][0]"],
      ].map(([beside, operand]): readonly [string, string, Expected] => {
        // (an unknown default beside a value the row admitted before is checked when the run uses it: `false`
        // converts to nothing, and its default, the host's `false`, is no number)
        const unknown = fallback === "hostValue";
        const plans = fits.includes(name) || (unknown && operand === "[hostValue][0]");
        return [
          `${what} default at ${name}, beside ${beside}`,
          `${PICK}${declaration}say "\${${name}(${operand}, default: ${fallback})}"\nexit\n`,
          plans
            ? {
                plans: true,
                warnsAt: operand!,
                warnings: 0,
                runs: [
                  ["7", ["7"]],
                  [false, unknown ? ["TSR058", "hostValue)"] : [shows]],
                ],
              }
            : { plans: false },
        ];
      }),
    ),
  );
}

for (const [name, source, expected] of [...CASES, ...defaultFamily()])
  test(`${name} (#5691)`, () => {
    const result = insideSlice(() => candidate(source));
    if (!expected.plans) {
      assert.ok(
        result === null ||
          (result.plan === null && result.diagnostics.some((d) => d.severity === "error")),
        `held: ${result === null ? "refused" : diagnosticsOf(result, source).join(", ")}`,
      );
      return;
    }
    assert.notEqual(
      result?.plan ?? null,
      null,
      result === null ? "refused" : diagnosticsOf(result, source).join(", "),
    );
    // (the operand's warnings as the case expects them; a function's own places may warn apart)
    const diagnostics = diagnosticsOf(result!, source);
    const at = diagnostics.filter((d) => d.endsWith(`@${expected.warnsAt}`));
    assert.ok(
      diagnostics.every((d) => d.startsWith("warning ")),
      diagnostics.join(", "),
    );
    if (expected.warnings === "at most one") assert.ok(at.length <= 1, diagnostics.join(", "));
    else assert.equal(at.length, expected.warnings ?? 1, diagnostics.join(", "));
    if (expected.code !== undefined) {
      const start =
        source.indexOf(`${expected.code.after}${expected.warnsAt}`) + expected.code.after.length;
      assert.ok(
        result!.diagnostics.some(
          (d) =>
            d.code === expected.code!.code &&
            d.span.start.offset === start &&
            d.span.end.offset === start + expected.warnsAt.length,
        ),
        diagnostics.join(", "),
      );
    }
    for (const [value, outcome] of expected.runs) {
      const ran = runWith(result!.plan!, value);
      if (expected.opens === true && outcome.at(-1) === "N?")
        assert.equal(ran.status, "waiting", `${name} with ${JSON.stringify(value)}`);
      if (outcome.length === 2 && /^TS[RV]\d{3}$/u.test(outcome[0]!))
        assert.equal(
          ran.failure?.split(":")[0],
          `${outcome[0]}@${source.indexOf(outcome[1]!)}`,
          `${name} with ${JSON.stringify(value)}`,
        );
      else
        assert.deepEqual(
          { says: ran.says, failure: ran.failure },
          { says: outcome, failure: null },
        );
    }
  });
