// #1272: three list joins the probe compiled and ran without host values.
const sources = [
  ["open", 'let u: list = [1]\nlet result = ([2] + u) + ["tail"]\nsay result.length\nexit\n'],
  ["null", "let nils: list[null] = [null]\nlet result = [1] + nils\nsay result.length\nexit\n"],
  [
    "inferred",
    'let u: list[boolean | string] = [true]\nfunction make { return u }\nlet held = make() + [false]\nlet result = held + ["tail"]\nsay result.length\nexit\n',
  ],
];
export const cases = sources;
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = [];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node runtime.mjs R/astra-m4-i1272-review-r2", "R/astra-m4-i1272-review-r2/commands.md:28"],
  ],
  sources: 3,
  sha256: "631f2cdd6f2b3019a1796dde86a7b965c7f106b5cc90221610614f891d5adff1",
};
