// captured two, three and related inputs; #1165.
// globals g1 to gn, each the one before it, in one file or split at g(n/2)
const chain = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => `global g${from + i} = g${from + i - 1}\n`).join(
    "",
  );
const files = (n, main, tail = "", split = false) => [
  { path: "main.tease", source: `${main}say "DONE"\nexit\n` },
  { path: "data.tease", source: `global g0 = 1.5\n${chain(1, split ? n / 2 : n)}${tail}end\n` },
  ...(split ? [{ path: "more.tease", source: `${chain(n / 2 + 1, n)}end\n` }] : []),
];
export const cases = [
  ...[false, true].flatMap((split) =>
    [136, 272].map((n) => files(n, `repeat g${n} {}\ng${n} = 2\n`, "", split)),
  ),
  ...[136, 272].map((n) => files(n, "", `global h: integer = g${n}\n`)),
  ...[136, 272].map((n) =>
    files(n, "check()\n", `global function check {\n  repeat g${n} {}\n}\n`),
  ),
].map((source, i) => [`original-${i + 1}`, source]);

export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node $g/family/family-b3.mjs",
      "D/1165/c4866420d9bf0dc376ae373aebee812815e5912c/generators/jobs/family-b3.sh:5",
    ],
  ],
  sources: 8,
  sha256: "f7d47590b7da2beded051c43419d03d3f739c414bef6ab92759816de126edfea",
};
