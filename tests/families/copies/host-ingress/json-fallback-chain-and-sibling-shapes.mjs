// #1253: the prior fallback shapes (chain, every, siblings, wide, mixed, file) at 4, the siblings also at 16 and 32.
const program = (fallback) =>
  `let parcel: object = fromJson(hostValue, default: ${fallback}, files: false)\nsay "complete"\nexit\n`;
// the leaf `{score: 4}` wrapped n times
const nest = (n, wrap) => Array.from({ length: n }).reduce((inner) => wrap(inner), "{score: 4}");
const chain = (n) => nest(n, (inner) => `{next: ${inner}}`);
const SHAPES = {
  chain,
  every: (n) => nest(n, (inner) => `{next: ${inner},score: 4}`),
  siblings: (n) => `{left: ${chain(n)},right: ${chain(n)}}`,
  wide: () => "{score: 4,missing: [1,2]}",
  mixed: (n) => `{bad: 4,rows: [${nest(n, (inner) => `{items: [${inner}]}`)}]}`,
  file: () => "{score: 4}",
};
export const cases = [
  ...Object.entries(SHAPES).map(([name, shape]) => [`63-${name}4/1`, program(shape(4))]),
  ...[16, 32].map((n) => [`63-siblings${n}/1`, program(SHAPES.siblings(n))]),
];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'add prior-$family-4 node prior-shapes.mjs "$root" "$family" 4',
      "R/astra-m4-i1253-review-evidence/queue-initial.sh:10",
    ],
    [
      'SX_HEAVY_MEM=2G SX_HEAVY_SWAP=0 sx-queue add --name astra-i1253-prior-siblings-$n --priority 2 --dir "$root" -- timeout 180m bash "$root/run-job.sh" prior-siblings-$n node prior-shapes.mjs "$root" siblings "$n"',
      "R/astra-m4-i1253-review-evidence/queue-helper-series.sh:10",
    ],
  ],
  sources: 8,
  sha256: "5cd9e87f5465a8bfea3306b57250181a79fe75d7ef4cb96669fe18f065a1ecb7",
};
