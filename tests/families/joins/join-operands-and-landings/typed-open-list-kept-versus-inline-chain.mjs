// 4 fixed probe inputs; #1310.
const fixedCases = [
  [
    "inline-1",
    'let a: list[integer] = [1]\nlet u: list = [2]\nlet held = a + u\nlet result = held + ["tail"]\nexit\n',
  ],
  [
    "inline-2",
    'let a: list[integer] = [1]\nlet u: list = [2]\nlet result = (a + u) + ["tail"]\nexit\n',
  ],
  [
    "inline-3",
    'let a: list[integer] = [1]\nlet u: list = [2]\nlet held = u + a\nlet result = held + ["tail"]\nexit\n',
  ],
  [
    "inline-4",
    'let a: list[integer] = [1]\nlet u: list = [2]\nlet held = a + u\nheld.add("tail")\nexit\n',
  ],
];
export const cases = fixedCases;
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node probe.mjs quick",
      "<evidence>/1310/64105f339108dec9005bad103b2f942e5bcadeb2/codex-r9/quick.jsonl:1 (its result's header)",
    ],
  ],
  sources: 4,
  sha256: "367db84bba38b5b19ce518c063a7b324bd32e2f4847ec48e52a925606448dc2b",
};
