// 1 fixed order witness source input.
export const cases = (() => {
  const source =
    'let flagHost = askChoice "flag"\nlet value: integer | string | null = null\nif flagHost { value = "bad" }\nsay value + 1\nexit\n';
  return [["source", source]];
})();
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node order-witness.mjs (no command recorded: its run without arguments)",
      "R/astra-m4-s8d-review-r2-evidence/order-witness.mjs",
    ],
  ],
  sources: 1,
  sha256: "4887217490a9370d36b2689a7c3acd48cc5d1ff5e4fbff6b658b5892248b529d",
};
