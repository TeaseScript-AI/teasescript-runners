// original left-fields-reads, left-same-field-reads and related inputs; #1310.
export const sizes = [64];
export const shapes = (() => {
  const terms = (k, term) => Array.from({ length: k }, (_, i) => term(i)).join(" + ");
  return {
    "left-fields-reads": (k) =>
      `let o = [{q: 1}]\nlet xs = o + ${terms(k, (i) => `[{p${i}: 1}] + o`)}\nsay xs.length\nexit\n`,
    "left-same-field-reads": (k) =>
      `let o = [{q: 1}]\nlet xs = o + ${terms(k, () => `[{q: 1}] + o`)}\nsay xs.length\nexit\n`,
    "left-fields-no-reads": (k) =>
      `let xs = [{q: 1}] + ${terms(k, (i) => `[{p${i}: 1}]`)}\nsay xs.length\nexit\n`,
    "left-numbers-reads": (k) =>
      `let o = [1]\nlet xs = o + ${terms(k, (i) => `[${i}] + o`)}\nsay xs.length\nexit\n`,
    "literal-fields-reads": (k) =>
      `let o = {q: 1}\nlet xs = [o, ${Array.from({ length: k }, (_, i) => `{p${i}: 1}, o`).join(", ")}]\nsay xs.length\nexit\n`,
  };
})();
export const checks = ["publication"];

// each shape at 128, as the original run recorded it
export const cases = Object.values(shapes).map((make, i) => [
  `original/${i + 1}/original-${2 * (i + 1)}`,
  make(128),
]);

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node reads-variants.mjs <tree> 64", "R/astra-m4-i1272-review-r2/builder/README.md:9"],
  ],
  sources: 10,
  sha256: "2a06f03a797e4443b8f284fb9cfa87b591739c1c5b0a571fdb21ed2f2e377d7a",
};
