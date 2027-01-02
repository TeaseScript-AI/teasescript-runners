// random-selection control and the collision-applied witness (an intended TSV001).
const generated = [
  [
    "original-2",
    "let groups: list[list[integer]] = [[], [21]]\nif groups.random().length > 0 { say groups.random().last }\nexit\n",
  ],
];

export const checks = ["publication"];

// collision-applied: the offered temporary name declared twice, the intended TSV001 its verdict shows.
const captured = [
  [
    "collision-applied",
    'let value = "inventory"\nlet remaining = [3, null]\nlet value = remaining[0]\nif value != null { repeat value {} }\nsay value\nexit\n',
  ],
];
export const cases = [...generated, ...captured];
export const meantUnparsed = { "collision-applied": "the intended TSV001" };

// the globals the recorded run passed
export const globals = [];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node check-extra.mjs (no command recorded: its run without arguments)",
      "R/astra-m4-s8d-review-r2-evidence/check-extra.mjs",
    ],
  ],
  sources: 2,
  sha256: "5ebef8836f8f2fbe6d387590bfe80544f6b2e9493e8fbba407c322ae1ba1a6ef",
};
