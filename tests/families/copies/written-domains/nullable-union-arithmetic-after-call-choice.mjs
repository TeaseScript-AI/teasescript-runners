// 1 fixed fixture delta source input.
export const cases = (() => {
  const source =
    'let choice: integer | string | null = null\nif askChoice "Continue?" { choice = "later" }\nsay choice + 2\nexit\n';
  return [["source", source]];
})();
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node fixture-delta.mjs <root>", "R/astra-m4-s8d-review-r3.md:67"]],
  sources: 1,
  sha256: "f99537cc46dd0b6a7f16e0d41b81c7ae4bb30b12201e8cd8de4e6aae8e493b47",
};
