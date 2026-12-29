// original source (`original-control.mjs`).
export const sizes = [64, 128];
const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const fields = (n, f) => rows(n, f).join(",");
const source = (stores, reads) =>
  [
    "let t:integer=1",
    `let root={${fields(128, (i) => `f${i}:{left:t,right:1}`)},${fields(128, (i) => `g${i}:1`)}}`,
    "let a=root",
    ...rows(128, (i) => `a.f${i}.right=2`),
    ...rows(stores, (i) => `a.g${i}=2`),
    ...rows(reads, (i) => `let r${i}=a.f${i}`),
    "exit",
  ].join("\n");
export const shapes = { source: (n) => source(n, n) };
export const checks = ["publication"];

// the original's two mixed counts of stores and reads
export const cases = [
  ["original/1/original-2", source(64, 128)],
  ["original/2/original-3", source(128, 64)],
];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node original-control.mjs", "R/astra-m4-f1-review-r3-evidence/reproduce.sh:33"]],
  sources: 4,
  sha256: "dc6ee56c024f14c0894ec90df359c641e0ca15ae8d52009357b34186c4919283",
};
