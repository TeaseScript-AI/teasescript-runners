// #1268: the guard cases it read in both polarities, name and index guards at a say, a repeat and a condition, each
// with its element index flipped (`polarity.mjs` over its own `case-results.json`).
// [consumer, its use of @, its fallback of @]
const CONSUMERS = [
  ["say", "say 2 * @", "(@ otherwise 0)"],
  ["repeat", 'repeat @ { say "r" }', "@ otherwise 0"],
  ["condition", 'if @ <= 7 { say "yes" }', "(@ otherwise 0)"],
];
// [subject, its first lines, what it reads, the guard's variable, the line binding it where the subject is no name]
const SUBJECTS = [
  ["name", "let n = a[0]\n", "n", "n", ""],
  ["index", "", "a[0]", "value", "let value = a[0]\n"],
];
export const cases = SUBJECTS.flatMap(([subject, first, read, bound, binding]) =>
  CONSUMERS.flatMap(([consumer, use, fallback]) => {
    const at = (body) => `let a = [7, null]\n${first}${body}\nexit\n`;
    return [
      [`guard-${subject}-${consumer}/analysis`, at(use.replace("@", read))],
      [
        `guard-${subject}-${consumer}/compile/check`,
        at(`${binding}if ${bound} != null { ${use.replace("@", bound)} }`),
      ],
      [
        `guard-${subject}-${consumer}/compile/fallback`,
        at(use.replace("@", fallback.replace("@", read))),
      ],
    ];
  }),
);

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "systemd-run --user --scope --quiet --unit=astra-i1268r4-polarity -p MemoryMax=2G -p MemorySwapMax=0 timeout 180m node polarity.mjs",
      "R/astra-m4-i1268-review-r4-evidence/COMMANDS.txt:53",
    ],
  ],
  sources: 18,
  sha256: "63cb9c779c484d22f07a8b0cb5563ea202c52d72e8adcbf45e2269841550b376",
};
