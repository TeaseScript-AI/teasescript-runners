// 2 fixed n1probe inputs; #1310.
const fixedCases = [
  ["inline-1", 'let xs: list[list[integer]] = [[1]]\nxs = [["bad"]]\nsay "DONE"\nexit\n'],
  ["inline-2", 'let xs = [[1]]\nxs = [["bad"]]\nsay "DONE"\nexit\n'],
];
export const cases = fixedCases;
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node n1probe.mjs (no command recorded: its run without arguments)",
      "<evidence>/1310/9a9b4382435f5eec49fd995ce5b171b7c2c012d8/tools/n1probe.mjs",
    ],
  ],
  sources: 2,
  sha256: "8fafd1ff1afdfac0969b13213a653357a146d468c07577a27390acb0e78b3309",
};
