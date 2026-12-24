import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { NUMERIC_FUNCTIONS, type NumericFunctionName } from "../../../src/language-facts.js";
import {
  domainFailure,
  NUMERIC_CONTRACTS,
  numericResult,
  parameterArgument,
  type NumericFunction,
} from "../../../src/numeric-functions.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { PARKED_SENTENCE } from "../../../src/type-inference/core/check-result/parked-faults.js";
import { playContinued, playValid, type PlayOptions } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function said(source: string, options: PlayOptions = {}): string[] {
  const result = playValid(source, options);
  assert.equal(result.failure, null, source);
  return result.said;
}

function diagnostics(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

function failure(
  source: string,
  options: PlayOptions = {},
): [string | undefined, string | undefined] {
  const failed = playValid(source, options).failure;
  return [failed?.code, failed?.message];
}

/** The checker sees through this function to its argument; `HOST` gives an unknown value. */
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";
// A host function that gives back its argument, so `dynamic(...)` gives a value that comes from the host.
const HOST = { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! };

test("abs, sqrt, and pow compute their results", () => {
  assert.deepEqual(
    said(
      [
        'say "${abs(-3)} ${abs(-2.5)} ${abs(4)} ${sqrt(16)} ${sqrt(2)} ${sqrt(0)}"',
        'say "${pow(2, 10)} ${pow(10, -2)} ${pow(4, 0.5)} ${pow(8, 1 / 3)} ${pow(-2, 3)} ${pow(-2, 2)}"',
        // 0 to the power 0 is 1, and a result too small to represent is 0.
        'say "${pow(0, 0)} ${pow(0, 2.5)} ${pow(10, -400)} ${pow(-0.5, 2001)}"',
        "exit",
      ].join("\n"),
    ),
    ["3 2.5 4 4 1.4142135623730951 0", "1024 0.01 2 2 -8 4", "1 0 0 0"],
  );
});

test("round to decimals rounds the number as written, half away from zero, and gives a number", () => {
  assert.deepEqual(
    said(
      [
        // The doubles nearest 2.675 and 1.005 are slightly below them, but they are written and so rounded as shown.
        'say "${round(2.675, decimals: 2)} ${round(1.005, decimals: 2)} ${round(-2.5, decimals: 0)} ${round(1234.5678, decimals: 1)}"',
        'say "${round(0.005, decimals: 2)} ${round(0.004, decimals: 2)} ${round(1e-7, decimals: 3)} ${round(2.5, decimals: 20)} ${round(pi, decimals: 4)}"',
        "exit",
      ].join("\n"),
    ),
    ["2.68 1.01 -3 1234.6", "0.01 0 0 2.5 3.1416"],
  );
  assert.deepEqual(diagnostics("let whole: integer = round(2.5, decimals: 0)\nexit"), [
    [
      "TSV041",
      "'whole' is declared as a whole number (integer), so it cannot take a number. Round the number with the floor, round or ceil function first.",
      "round(2.5, decimals: 0)",
    ],
  ]);
});

test("round's decimals that is no whole number and floor's named decimals fail with the fix, compiled and when run", () => {
  assert.deepEqual(diagnostics("say round(2.5, decimals: 1.5)\nexit"), [
    ["TSV043", "round(...) needs decimals: to be a whole number of at least 0, not 1.5.", "1.5"],
  ]);
  assert.deepEqual(diagnostics("say floor(2.5, decimals: 1)\nexit"), [
    ["TSV022", "floor() takes its arguments without names. Remove 'decimals:'.", "decimals"],
  ]);
  assert.deepEqual(failure(`${DYNAMIC}say round(2.5, decimals: dynamic(-1))\nexit`), [
    "TSR039",
    "round(...) needs decimals: to be a whole number of at least 0, not -1.",
  ]);
});

test("mod takes the divisor's sign where % keeps the dividend's, sign gives -1, 0, or 1, and clamp bounds a number", () => {
  assert.deepEqual(
    said(
      [
        'say "${mod(-1, 3)} ${mod(7, -3)} ${mod(-7, -3)} ${mod(5.5, 2)} ${mod(6, 3)} ${-1 % 3} ${7 % -3}"',
        'say "${sign(-4)} ${sign(0)} ${sign(2.5)} ${clamp(15, 1, 10)} ${clamp(-3, 1, 10)} ${clamp(5.5, 1, 10)} ${clamp(4, 4, 4)}"',
        'say "${pi} ${2 * pi}"',
        "exit",
      ].join("\n"),
    ),
    ["2 -2 -1 1.5 0 -1 1", "-1 0 1 10 1 5.5 4", "3.141592653589793 6.283185307179586"],
  );
  assert.deepEqual(
    diagnostics(
      [
        "let wrapped: integer = mod(-7, 3)",
        "let bounded: integer = clamp(4, 1, 10)",
        "let direction: integer = sign(-2.5)",
        "let part: number = mod(7.5, 2)",
        "let circle: number = pi",
        "exit",
      ].join("\n"),
    ),
    [],
  );
  assert.deepEqual(
    diagnostics("let part: integer = mod(7.5, 2)\nlet area: integer = pi\nexit").map(
      ([code, , text]) => [code, text],
    ),
    [
      ["TSV041", "mod(7.5, 2)"],
      ["TSV041", "pi"],
    ],
  );
  // `pi` is a protected name, so neither a script nor a host can declare it.
  assert.deepEqual(diagnostics("let pi = 3\nexit")[0]?.[0], "TSV001");
  assert.deepEqual(
    compileSource("say pi\nexit", { globals: ["pi"] }).diagnostics.map(
      (diagnostic) => diagnostic.message,
    ),
    ["Configured name 'pi' conflicts with a protected TeaseScript name."],
  );
});

test("abs keeps an integer whole, and pow and sqrt give a number", () => {
  assert.deepEqual(
    diagnostics(
      [
        "function area(side: integer) {",
        "    let whole: number = pow(side, 2)",
        "    let distance: integer = abs(side - 10)",
        "    let none: number = pow(side, 0)",
        "    return whole + distance + none",
        "}",
        "let root: number = sqrt(9)",
        "say area(3)",
        "exit",
      ].join("\n"),
    ),
    [],
  );
  const cannot = (name: string) =>
    `'${name}' is declared as a whole number (integer), so it cannot take a number. Round the number with the floor, round or ceil function first.`;
  const shapes = [
    "function shapes(power: integer, ratio: number) {",
    "    let root: integer = sqrt(9)",
    "    let grown: integer = pow(2, power)",
    "    let half: integer = pow(4, -1)",
    "    let part: integer = pow(ratio, 2)",
    "    let size: integer = abs(ratio)",
    "}",
    "shapes(2, 0.5)",
    "exit",
  ].join("\n");
  assert.deepEqual(
    compileSource(shapes).diagnostics.map(({ severity, code, message, span }) => [
      `${severity} ${code}`,
      message,
      shapes.slice(span.start.offset, span.end.offset),
    ]),
    [
      ["error TSV041", cannot("root"), "sqrt(9)"],
      ["error TSV041", cannot("grown"), "pow(2, power)"],
      ["error TSV041", cannot("half"), "pow(4, -1)"],
      ["error TSV041", cannot("part"), "pow(ratio, 2)"],
      ["error TSV041", cannot("size"), "abs(ratio)"],
    ],
  );
  // A value the compiler cannot know is checked where it is stored.
  const hosted = { builtins: HOST, warnings: ["TSV041", "TSV078"] };
  assert.deepEqual(said(`let whole: integer = abs(dynamic(-2))\nsay "\${whole}"\nexit`, hosted), [
    "2",
  ]);
  assert.deepEqual(failure("let whole: integer = abs(dynamic(-2.5))\nexit", hosted), [
    "TSR058",
    "'whole' holds a whole number (integer), so it cannot take 2.5. Round the number with the floor, round or ceil function first.",
  ]);
});

test("a call without a finite result is a compile error when the arguments are known, and a runtime error otherwise", () => {
  const cases: [string, string, string?][] = [
    ["pow(0, -1)", "pow(0, -1) has no result: it divides by zero."],
    ["pow(10, 400)", "pow(10, 400) gives a number too large to represent. Use smaller values."],
    ["pow(-10, 401)", "pow(-10, 401) gives a number too large to represent. Use smaller values."],
  ];
  for (const [call, message, at = call] of cases) {
    assert.deepEqual(diagnostics(`say ${call}\nexit`), [["TSV043", message, at]], call);
    const hidden = call.replace(/-?[\d.]+/gu, (number) => `dynamic(${number})`);
    assert.deepEqual(
      failure(`say ${hidden}\nexit`, { builtins: HOST, warnings: ["TSV078", "TSV078"] }),
      ["TSR036", message],
      hidden,
    );
  }
});

/**
 * Calls of the numeric functions whose numbers fail one domain, the first in the contract's order: each domain of every
 * contract has one. Where given, the runtime code, the exact message and the compiler's highlighted text for the known
 * call, written out independently of the contract.
 */
const INVALID: readonly {
  readonly name: NumericFunctionName;
  readonly values: readonly number[];
  readonly named?: Readonly<Record<string, number>>;
  readonly exact?: readonly [code: string, message: string, highlighted: string];
}[] = [
  { name: "round", values: [2.5], named: { decimals: -1 } },
  {
    name: "sqrt",
    values: [-4],
    exact: ["TSR036", "sqrt(-4) has no result: a negative number has no square root.", "-4"],
  },
  { name: "pow", values: [0, -0.5] },
  {
    name: "pow",
    values: [-8, 0.5],
    exact: [
      "TSR036",
      "pow(-8, 0.5) has no result: a negative base needs a whole exponent.",
      "pow(-8, 0.5)",
    ],
  },
  {
    name: "mod",
    values: [5, 0],
    exact: ["TSR036", "mod(...) has no result: it divides by zero.", "0"],
  },
  {
    name: "clamp",
    values: [5, 10, 1],
    exact: [
      "TSR039",
      "clamp(...) needs a min that is at most its max, but min 10 is above max 1.",
      "clamp(5, 10, 1)",
    ],
  },
  {
    name: "ln",
    values: [0],
    exact: ["TSR036", "ln(0) has no result: only a number above 0 has a logarithm.", "0"],
  },
  {
    name: "log10",
    values: [-1],
    exact: ["TSR036", "log10(-1) has no result: only a number above 0 has a logarithm.", "-1"],
  },
  {
    name: "asin",
    values: [2],
    exact: [
      "TSR036",
      "asin(2) has no result: only a number from -1 through 1 has an arcsine.",
      "2",
    ],
  },
  {
    name: "acos",
    values: [-1.5],
    exact: [
      "TSR036",
      "acos(-1.5) has no result: only a number from -1 through 1 has an arccosine.",
      "-1.5",
    ],
  },
];

test("a domain of a numeric function's numbers fails alike when the compiler can see them, whatever the others are", () => {
  const covered = new Set<string>();
  for (const { name, values, named = {}, exact } of INVALID) {
    const numeric: NumericFunction = NUMERIC_CONTRACTS[name];
    const failing = numeric.domains.findIndex(
      (domain) => domainFailure({ ...numeric, domains: [domain] }, values, named) !== undefined,
    );
    assert.notEqual(failing, -1, `${name} ${JSON.stringify({ values, named })}: no domain fails`);
    covered.add(`${name} ${failing}`);
    const { reads } = numeric.domains[failing]!;
    const { failure: message, code } = domainFailure(numeric, values, named)!;
    if (exact !== undefined) assert.deepEqual([code, message], exact.slice(0, 2), name);
    // The call with each number as `write` writes it, from its parameter and its value.
    const call = (write: (parameter: string, value: number) => string) =>
      `${name}(${[
        ...values.map((value, position) => write(numeric.parameters[position]!, value)),
        ...Object.entries(named).map(
          ([parameter, value]) => `${parameter}: ${write(parameter, value)}`,
        ),
      ].join(", ")})`;
    // The runtime checks the numbers it is given, before the result; each comes from the host, so each warns, the
    // digits as a number that may not be whole.
    const hidden = call((_, value) => `dynamic(${value})`);
    const warnings = [...values.map(() => "TSV078"), ...Object.keys(named).map(() => "TSV043")];
    assert.deepEqual(
      failure(`say ${hidden}\nexit`, { builtins: HOST, warnings }),
      [code, message],
      hidden,
    );
    // The compiler gives the runtime's text when it sees all the numbers, and when it sees only those the domain reads.
    // A domain of one number names it.
    const known = call((_, value) => String(value));
    const one =
      reads.length === 1 ? String(parameterArgument(numeric, reads[0]!, values, named)) : undefined;
    assert.deepEqual(diagnostics(`say ${known}\nexit`), [["TSV043", message, one ?? known]], known);
    if (exact !== undefined) assert.equal(one ?? known, exact[2], known);
    const seen = call((parameter, value) => (reads.includes(parameter) ? String(value) : "n"));
    // (in a function no one calls: a warning, ADR 0021 rule 1.11)
    assert.deepEqual(
      diagnostics(`function f(n) {\n    return ${seen}\n}\nexit`),
      [["TSV043", `${message} ${PARKED_SENTENCE}`, one ?? seen]],
      seen,
    );
  }
  for (const name of NUMERIC_FUNCTIONS)
    NUMERIC_CONTRACTS[name].domains.forEach((_, index) =>
      assert.ok(covered.has(`${name} ${index}`), `${name} domain ${index}`),
    );
  // Numbers the compiler cannot see, or that no domain refuses, compile.
  for (const source of [
    "function f(n) {\n    return clamp(n, 1, n) + mod(n, n) + pow(n, -1) + pow(-8, n)\n}\nexit",
    "function f(n) {\n    return round(n, decimals: 2) + sqrt(n) + ln(n)\n}\nexit",
    "say clamp(4, 4, 4)\nsay mod(0, 3)\nsay pow(0, 0)\nsay pow(-8, 3)\nsay round(2.5, decimals: 0)\nexit",
  ])
    assert.deepEqual(diagnostics(source), [], source);
});

test("numeric functions check their arguments", () => {
  assert.deepEqual(
    diagnostics(
      [
        "function check(maybe: integer | null, choice: integer | string) {",
        '    say pow(2, "3")',
        "    say sqrt()",
        "    say pow(2)",
        "    say abs(2, by: 1)",
        "    say abs(maybe)",
        "    say sqrt(choice)",
        "}",
        "exit",
      ].join("\n"),
    ),
    [
      [
        "TSV043",
        "pow(...) needs a number, not text (string). Convert the text with the toNumber function.",
        '"3"',
      ],
      ["TSV020", "sqrt() takes 1 argument (value), received 0.", "sqrt()"],
      ["TSV020", "pow() takes 2 arguments (base, exponent), received 1.", "pow(2)"],
      ["TSV022", "abs() takes its arguments without names. Remove 'by:'.", "by"],
      [
        "TSV043",
        "'maybe' must be checked for null before it is used here: its type is 'integer?' (line 1). Check it first: if maybe != null { ... }, or give a fallback: maybe otherwise 0",
        "maybe",
      ],
      [
        "TSV043",
        "'choice' may be text (string). Check it first: if choice is integer { ... }",
        "choice",
      ],
    ],
  );
  assert.deepEqual(failure(`${DYNAMIC}say pow(dynamic("2"), 3)\nexit`), [
    "TSV043",
    "pow(...) needs a number, not text (string). Convert the text with the toNumber function.",
  ]);
  assert.deepEqual(failure(`${DYNAMIC}say abs(dynamic(null))\nexit`), [
    "TSV043",
    "abs(...) needs a number, not null.",
  ]);
});

test("the numeric functions are protected names", () => {
  for (const [source, name] of [
    ["function sqrt(value) {\n    return value\n}\nexit", "sqrt"],
    ["let pow = 2\nexit", "pow"],
    ["function size(abs) {\n    return 1\n}\nexit", "abs"],
    ["let sign = 1\nexit", "sign"],
    ["let mod = 1\nexit", "mod"],
    ["let clamp = 1\nexit", "clamp"],
  ] as const) {
    assert.deepEqual(
      diagnostics(source),
      [
        [
          "TSV001",
          `Declaration '${name}' conflicts with a protected TeaseScript name. Choose another name, such as '${name}Value'.`,
          name,
        ],
      ],
      source,
    );
  }
});

test("pow gives the correctly rounded result with the same operations on every JavaScript engine", () => {
  const pow = (base: number, exponent: number) =>
    numericResult(NUMERIC_CONTRACTS.pow, [base, exponent], {});
  // Whole powers of whole numbers, rounded once from the exact BigInt power.
  for (const [base, exponent] of [
    [477, 6],
    [3, 33],
    [7, 18],
    [10, 22],
    [10, 23],
    [999, 11],
    [2, 1023],
  ] as const)
    assert.equal(
      pow(base, exponent),
      Number(BigInt(base) ** BigInt(exponent)),
      `${base}^${exponent}`,
    );
  // Correctly rounded values from 80-digit decimal arithmetic. V8's Math.pow is one unit in the last place off for the
  // first five, and Safari's for 1.1^10, which it computes by repeated multiplication.
  const refereed: [number, number, number][] = [
    [92.63995888177305, -9.85121170990169, 4.2135973070201036e-20],
    [97.43515143636614, -11, 1.3308456538995108e-22],
    [0.9999995740084033, 318580697.75626063, 1.150033965102615e-59],
    [4.83837039250195e-170, -0.6492089240346104, 8.336894623646192e109],
    [2141.365429852158, 0.0625, 1.6149838146607784],
    [1.1, 10, 2.5937424601000023],
    [10, -5, 0.00001],
  ];
  for (const [base, exponent, expected] of refereed)
    assert.equal(pow(base, exponent), expected, `${base}^${exponent}`);
  // Subnormal results round once, and below half the smallest one the result is 0.
  assert.equal(pow(2, -1074), 5e-324);
  assert.equal(pow(0.5, 1074), 5e-324);
  assert.equal(pow(2, -1075), 0);
  // Extreme exponents end quickly: beyond any finite double, or within rounding of 1.
  assert.deepEqual(pow(1.0000001, 1e300), {
    failure: "pow(1.0000001, 1e+300) gives a number too large to represent. Use smaller values.",
    code: "TSR036",
  });
  assert.equal(pow(0.9999999, 1e300), 0);
  assert.equal(pow(3, 5e-324), 1);
  assert.equal(pow(-1, 1e300), 1);
});

test("numeric results play the same restored or forked at every stop", async () => {
  const source = [
    "let side = 3",
    "let area = pow(side, 2)",
    "wait 1 s",
    "let root = sqrt(area + 7)",
    "wait 1 s",
    'say "${area} ${root} ${abs(-root)} ${pow(root, 0.5)}"',
    "exit",
  ].join("\n");
  const equivalent = await playContinued(source);
  assert.deepEqual(equivalent.said, ["9 4 4 2"]);
});
