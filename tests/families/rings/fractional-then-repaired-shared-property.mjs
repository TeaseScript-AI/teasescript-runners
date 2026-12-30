// 1 fixed sharing props source input; #1375.
export const cases = (() => {
  const source =
    'let item = {v0: 1}\nif askChoice("Fraction?") { item.v0 = 1.5 }\nitem.v0 = 1\nlet archive = [{data: item}, {data: item}]\nlet out: integer = archive.first.data.v0\nexit\n';
  return [["source", source]];
})();
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node sharing-props.mjs (no command recorded: its run without arguments)",
      "R/astra-m4-g3-p1-review-evidence/builder-probe/sharing-props.mjs",
    ],
  ],
  sources: 1,
  sha256: "92701b67c505bf84361e9a06b396c556e6696c5941b2370e25cd69cb907c7498",
};
