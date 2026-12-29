// original case-(null), case-8 and related inputs.
const generated = (() => {
  const cases = [];
  for (const [type, literals] of [
    ["integer | null", ["(null)"]],
    ["number | string | null", ["8", "(8.0)", "-0"]],
    ["number | string | null", ["3.75", "(-3.75)"]],
    ["string | null", ['"orchid"', '("orchid")']],
    ["boolean | null", ["false", "((true))"]],
    ["duration | null", ["3 min", "180 s", "-250 ms"]],
    ["calendarDuration | null", ["2 calendar years", "24 calendar months"]],
    ["angle | null", ["180 deg", "3.141592653589793 rad", "-0 deg", "0 rad"]],
  ])
    for (const literal of literals)
      cases.push([
        `case-${literal}`,
        `let sample: ${type} = load("review.case", default: null)\nswitch sample { case ${literal} { say sample } default { say "other" } }\nexit\n`,
      ]);
  for (const literal of ["3..=6", "is integer", "false, true"])
    cases.push([
      `refused-${literal}`,
      `let needle = 4\nlet sample: integer | boolean | null = load("review.refused", default: null)\nswitch sample { case ${literal} { say sample } default { say 0 } }\nexit\n`,
    ]);
  const prefix =
    'let takeAlternate = askBoolean "take alternate?"\nlet payload: integer | string | boolean | null = 7\n';
  for (const [name, expression] of [
    ["parenthesized-left", "(null) otherwise null"],
    ["string-right", 'null otherwise "cobalt"'],
    ["boolean-right", "null otherwise false"],
    ["integer-right", "null otherwise 11"],
    ["wrong-requested-kind", "null otherwise 11"],
    ["dead-right", "11 otherwise null"],
    ["uncertified-left", "[11].get(0, default: null) otherwise null"],
  ])
    cases.push([
      name,
      `${prefix}if takeAlternate { payload = ${expression} }\nsay payload\nexit\n`,
    ]);
  for (const [name, calls] of [
    ["no-call", ""],
    ["omitted", "inspect()"],
    ["supplied", "inspect(11)"],
    ["named", "inspect(value: 11)"],
    ["two-sites", "inspect()\ninspect(11)"],
  ])
    cases.push([
      `default-${name}`,
      `function inspect(value: integer? = (null) otherwise null) { repeat value {} }\n${calls}\nexit\n`,
    ]);
  cases.push([
    "not-live-right",
    `${prefix}if false { payload = null otherwise null }\nsay payload\nexit\n`,
  ]);
  return cases;
})();

for (const input of [
  ["original/1/original-35", "switch hostValue { case 8 { say 1 } }\nexit\n"],
  ["original/2/original-36", "switch hostValue { case 3 min { say 1 } }\nexit\n"],
  ["original/3/original-37", "switch hostValue { case 2 calendar years { say 1 } }\nexit\n"],
  ["original/4/original-38", "switch hostValue { case 180 deg { say 1 } }\nexit\n"],
  ["original/5/original-39", "switch hostValue { case -0 deg { say 1 } }\nexit\n"],
])
  generated.push(input);

export const checks = ["publication"];

// The literal identity programs it compiled on their own.
const captured = [
  ["identity/8.0", "switch hostValue { case 8.0 { say 1 } }\nexit\n"],
  ["identity/180 s", "switch hostValue { case 180 s { say 1 } }\nexit\n"],
  ["identity/24 calendar months", "switch hostValue { case 24 calendar months { say 1 } }\nexit\n"],
  [
    "identity/3.141592653589793 rad",
    "switch hostValue { case 3.141592653589793 rad { say 1 } }\nexit\n",
  ],
  ["identity/0 rad", "switch hostValue { case 0 rad { say 1 } }\nexit\n"],
];
export const cases = [...generated, ...captured];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node <root>/u1.mjs", "R/astra-m4-s10p2a-review/commands.txt:22"]],
  sources: 44,
  sha256: "ba1099068177a78592a056d9bc390d2334c46608de2fde9f2a7bfa1a1f22f358",
};
