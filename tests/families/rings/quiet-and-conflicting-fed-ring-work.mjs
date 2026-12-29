// original many-quiet, many-conflict and related inputs; #1394.
const corpus = (() => {
  const { families } = (() => {
    const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i));
    const families = {};
    const reads = (k) => rows(k, (i) => `say "\${a${i}.p0}"`);
    const manyFed = (k, other, read) =>
      [
        "let good = {p0: 1}",
        `let other = {p0: ${other}}`,
        "let a0 = good",
        ...rows(k - 1, (i) => `let a${i + 1} = a${i}`),
        `a0 = a${k - 1}`,
        ...rows(k - 1, (i) => `a${i + 1} = other`),
        ...(read ? reads(k) : []),
        "exit",
      ].join("\n");
    const chord = (k, other, read) => {
      const fields = (v) => rows(k, (i) => `p${i}: ${v}`).join(", ");
      return [
        `let source = {${fields("1")}}`,
        `let other = {${fields(other)}}`,
        "let a0 = source",
        ...rows(k - 1, (i) => `let a${i + 1} = a${i}`),
        `a0 = a${k - 1}`,
        ...rows(k, (i) => `a${i} = a${(i + 2) % k}`),
        `a${k - 1} = other`,
        ...(read ? reads(k) : []),
        "exit",
      ].join("\n");
    };
    for (const [name, make] of [
      ["i1339-many-fed", manyFed],
      ["i1339-chord", chord],
    ])
      families[name] = (k) => ({
        "quiet-read": make(k, "2", true),
        "quiet-unread": make(k, "2", false),
        "conflict-read": make(k, '"x"', true),
        "conflict-unread": make(k, '"x"', false),
      });
    return { families };
  })();
  const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const shapes = {
    "many-quiet": (k) => families["i1339-many-fed"](k)["quiet-read"],
    "many-conflict": (k) => families["i1339-many-fed"](k)["conflict-read"],
    "chord-quiet": (k) => families["i1339-chord"](k)["quiet-read"],
    "chord-third": (k) => {
      const fields = (v) => rows(k, (i) => `p${i}: ${v}`).join(", ");
      return [
        `let source = {${fields(1)}}`,
        `let other = {${fields(2)}}`,
        "let a0 = source",
        ...rows(k - 1, (i) => `let a${i + 1} = a${i}`),
        `a0 = a${k - 1}`,
        ...rows(k, (i) => `a${i} = a${(i + 3) % k}`),
        `a${k - 1} = other`,
        ...rows(k, (i) => `say "\${a${k - 1 - i}.p0}"`),
        "exit",
      ].join("\n");
    },
    "neighbor-local": (k) =>
      [
        "let source = {p: 1, q: 1}",
        "let a0 = source",
        ...rows(k - 1, (i) => `let a${i + 1} = a${i}`),
        `a0 = a${k - 1}`,
        ...rows(k, (i) => `a${i}.q = 2`),
        ...rows(k, (i) => `let b${i} = a${i}\nsay "\${b${i}.p}"`),
        "exit",
      ].join("\n"),
    "neighbor-written": (k) =>
      [
        "let typed: integer? = 1",
        "let source = {p: typed, q: 1}",
        "let a0 = source",
        ...rows(k - 1, (i) => `let a${i + 1} = a${i}`),
        `a0 = a${k - 1}`,
        ...rows(k, (i) => `a${i} = source`),
        ...rows(k, (i) => `say "\${a${i}.p}"`),
        "exit",
      ].join("\n"),
  };
  return { shapes: shapes };
})();
// growth.mjs's sizes: the many-fed shapes at 48, 96 and 192, the others at 24, 48 and 96
export const cases = Object.entries(corpus.shapes).flatMap(([name, make]) =>
  (name.startsWith("many") ? [48, 96, 192] : [24, 48, 96]).map((k) => [`${name}@${k}`, make(k)]),
);

export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node growth.mjs <build> growth-<tree>-<mode>.jsonl <mode>",
      "R/astra-m4-g5-5a-review-evidence/README.md:25",
    ],
  ],
  sources: 18,
  sha256: "76edcec7c59c0197761cbfee0c037ef71791d2ad294ebd0af73ce9f27bc879ac",
};
