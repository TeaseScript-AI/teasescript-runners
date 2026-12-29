// captured chain-1-false, chain-1-true and related inputs; #1375.
// the first nine are the descendant replay's first nine programs
import { cases as descendants } from "./nested-chain-descendant-reads-and-stores.mjs";

export const cases = [
  ...descendants.slice(0, 9).map(([, source], i) => [`original-${i + 1}`, source]),
  [
    "original-10",
    "let alpha = {branch: [{leaf: 1}]}\nlet beta = {branch: [{leaf: 2}]}\nsay alpha.branch[0].leaf\nsay beta.branch[0].leaf\nexit\n",
  ],
];

export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "- `node cache-family.mjs`: nine sources; chains at depths 1, 3 and 5 with alternating index/property",
      "R/astra-m4-g3-p1-review-r2-evidence/README.md:33",
    ],
  ],
  sources: 10,
  sha256: "671c8be3217cd88302dbca8b41dd5e32d06e12ff595b7e1a82b5bcadc2305662",
};
