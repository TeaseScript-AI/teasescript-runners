// S6c: a choice whose value is a list of 30,000 cells, `1 + 0` or the host value, read as its first integer.
const source = (cell, k) =>
  `let choice = {text: "A", value: [${Array.from({ length: k }, () => cell).join(",")}]}\nlet picked: integer = (askChoice [choice]).first\nexit`;
export const cases = [
  ["original/30000", source("1 + 0", 30000)],
  ["host/30000", source("hostValue", 30000)],
];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node property.mjs mutants/spread-property original 30000",
      "R/astra-m4-s6c-review-evidence/property-original.jsonl:1",
    ],
    [
      "node property.mjs wt host 30000",
      "R/astra-m4-s6c-review-evidence/property-host-clean.jsonl:1",
    ],
  ],
  sources: 2,
  sha256: "11e7001dba666220890c406f1ea943b8316e7dc6c2332a79a023a6d7af251a93",
};
