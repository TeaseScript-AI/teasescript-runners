// S8c: 25 value aliases from a 1.75 or 3 seed, a repeat and an overwrite.
export const cases = ["1.75", "3"].map((seed, i) => [
  `runtime-read-j0-input${i + 1}`,
  `let seed = ${seed}\nlet value0 = seed\n${Array.from({ length: 24 }, (_, k) => `let value${k + 1} = value${k}\n`).join("")}repeat value24 {}\nvalue24 = 3\nsay "DONE"\nexit\n`,
]);

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node runtime-read.mjs", "R/astra-m4-s8c-review-evidence/README.md:17"]],
  sources: 2,
  sha256: "a789667bd4d5ba619dbb93c4356cfb5e1c8f44be21b1cdf518b53b3f48714d92",
};
