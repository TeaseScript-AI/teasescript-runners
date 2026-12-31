// captured extra inputs; #1241.
const deep = (prefix, step) => [1024, 1025].map((depth) => `${prefix}${step.repeat(depth)}\nexit`);
const named = (first, sources) => sources.map((source, i) => [`original-${first + i}`, source]);
export const cases = [
  ...named(1, [
    ...deep("let v = hostValue\nsay v", "[0]"),
    ...deep("let v = hostValue\nsay v", ".first"),
  ]),
  ["original-5", 'let x = "hi"\nsay x.size\nlet d: duration = 3\nsay [1].join\nexit'],
  ["original-6", "let n = [2, null].random()\nlet d: duration = 2 * (n + 1)\nsay d\nexit"],
  ["original-7", "let seed = {n: 2}\nlet state = seed\nstate = hostValue\nrepeat state.n {}\nexit"],
  ...named(8, deep("let conversion: duration = 3\nlet v = [1]\nlet n: integer = v", "[0]")),
  ["original-10", "let n = [2, null].random()\nlet d: duration = 2 * (3 + (n * 4))\nsay d\nexit"],
  ["original-11", 'let x = "hello"\nsay x.size\nlet d: duration = 3\nsay [1].join\nexit'],
];

export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["extra.mjs oracle", "R/astra-m4-i1241-review-r4/COMMANDS:11"],
    ["extra.mjs apart", "R/astra-m4-i1241-review-r4/COMMANDS:12"],
    ["extra.mjs emit", "R/astra-m4-i1241-review-r4/COMMANDS:13"],
    ["extra.mjs forced-depth", "R/astra-m4-i1241-review-r4/COMMANDS:14"],
    ["extra.mjs natural-depth", "R/astra-m4-i1241-review-r4/COMMANDS:15"],
    ["extra.mjs depth", "R/astra-m4-i1241-review-r4/COMMANDS:17"],
  ],
  sources: 11,
  sha256: "5d99cfc86ed8608c574aa84cb376a6c3d5d9185aa67f9f14adec4aa04ad5a68b",
};
