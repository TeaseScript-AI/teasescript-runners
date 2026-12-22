// S8c: a main and a data file with an alias chain of n globals, n = 136 and 192, as two runs built them, the later in
// #1165: the same programs, so one module stands for both runs.
export const cases = [136, 192].map((n, i) => [
  `multi-file-j0-input${i + 1}`,
  [
    { path: "main.tease", source: `repeat g${n} {}\ng${n} = 2\nsay "DONE"\nexit` },
    {
      path: "data.tease",
      source: `global g0 = 1.5\n${Array.from({ length: n }, (_, k) => `global g${k + 1} = g${k}\n`).join("")}end`,
    },
  ],
]);

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node multi-file.mjs 136 192", "R/astra-m4-s8c-review-evidence/README.md:19"],
    ["env TREE=main node multi-file.mjs 136", "R/astra-m4-s8c-review-evidence/README.md:20"],
    [
      'TREE=$t timeout 3600 node $g/astra/astra-b3.mjs 136 192 > "$out/b3-$t.jsonl" 2> "$out/b3-$t.err"; echo "b3 $t exit $?" >> "$out/summary.txt"',
      "<evidence>/1165/c4866420d9bf0dc376ae373aebee812815e5912c/generators/jobs/astra.sh:7",
    ],
  ],
  sources: 2,
  sha256: "2bbf33ff88b726bd9157589ed7d0c21fbb98b891b819139b470dd3a20b25f780",
};
