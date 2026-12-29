// `r2 repeated/('good', 'bad', 'bad')/[2, 0, 1]/True`, `r2 repeated/('good', 'flag', 'flag')/[2, 0, 1]/True` and related
// fixed cases; #1293.
// each ordered pair of distinct values: a0 holds the first, a2 and a1 the second
const VALUES = ["good", "bad", "flag"];
const archivedCases = VALUES.flatMap((first) =>
  VALUES.filter((second) => second !== first).map((second) => [
    `r2 repeated/('${first}', '${second}', '${second}')/[2, 0, 1]/True`,
    `let good={n:1}\nlet bad={n:"x"}\nlet flag={n:true}\nlet a2=${second}\nlet a0=${first}\nlet a1=${second}\na2=a0\na1=a2\na0=a1\nexit`,
  ]),
);
export const cases = archivedCases;
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node matrix.mjs <root> cases.json (four trees, four modes)",
      "<evidence>/1293/7d6c5fb2f/review-r3/submit-matrix.sh:3",
    ],
    [
      "its six `r2 repeated/` cases with their head rows, as Sol kept them (r2-permutations.json)",
      "R/sol-m4-admission-design-g5-r1-evidence/collect.py:68-71",
    ],
  ],
  sources: 6,
  sha256: "6436801e206edffa5dc8f5190031f61996cd57467c6599580662c76e1e087011",
};
