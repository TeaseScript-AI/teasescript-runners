// 4 fixed quiet reads inputs; #1165 (`quiet-reads.mjs`).
// all named "0": a source's name is part of its baseline place
export const cases = [
  [
    "0",
    "let amount = 9.0\nif amount is integer { amount = 4.5\nlet accepted: number = amount\nsay accepted }\nexit",
  ],
  [
    "0",
    "let option: integer | boolean = true\nlet accepted: integer | boolean = option\nsay accepted\nexit",
  ],
  [
    "0",
    "let option: integer? = null\noption = 2\nlet accepted: integer? = option\nsay accepted\nexit",
  ],
  [
    "0",
    "let original = 9.0\nlet sample = original\nif sample is integer { sample = 1.5\nlet accepted: number = sample\nsay accepted }\nexit",
  ],
];
export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ['node <evidence>/probe/"$kind".mjs "$name" "$mode"', "R/astra-m4-s8b-r6-evidence/job.sh:8"],
  ],
  sources: 4,
  sha256: "7cdf5d63802745bb29c8fd3fa06c439ee88c609445c50bab6ce0a036409f25d8",
};
