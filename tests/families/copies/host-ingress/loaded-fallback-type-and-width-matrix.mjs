// #1253: its runtime shapes, six fallback and type families at 4, 16, 32 and 64 and three at 16 alone, loaded or not.
// each family's default at a width n: [name, its declared type, the default]
const repeat = (n, wrap, inner) =>
  Array.from({ length: n }).reduce((value, _, i) => wrap(value, i), inner);
const chain = (n) => `${"{next:".repeat(n)}{score:0}${"}".repeat(n)}`;
const WIDE_FAMILIES = [
  ["lists", "object", (n) => `{xs:${"[".repeat(n)}{n:0}${"]".repeat(n)},bad:0}`],
  // a list at every third level, counted from the innermost
  [
    "mixed",
    "object",
    (n) =>
      `{xs:${repeat(n, (v, i) => (i % 3 === 0 ? `[${v}]` : `{next:${v}}`), "{score:0}")},bad:0}`,
  ],
  ["chain", "object", chain],
  ["optional", "object?", chain],
  ["every", "object", (n) => repeat(n, (v) => `{next:${v},bad:0}`, "{score:0}")],
  [
    "wide",
    "object",
    (n) => `{${Array.from({ length: n }, (_, i) => `p${i}:{nums:[0],bad:0}`).join(",")}}`,
  ],
];
const FIXED_FAMILIES = [
  ["any", "object", () => "{open:null,bad:0}"],
  ["nullable-list", "object", () => "{xs:[null,[0]],bad:0}"],
  ["object-list", "list[object]", () => "[{score:0}]"],
];
// each default read by fromJson or loaded
const fallbacks = (families, widths) =>
  families.flatMap(([name, type, value]) =>
    widths.flatMap((n) =>
      [false, true].map((loaded) => {
        const read = loaded
          ? `load("cache", default:${value(n)})`
          : `fromJson(hostValue, default:${value(n)}, files:false)`;
        return [`${name}/${n}/${loaded}`, `let parcel: ${type} = ${read}\nsay "complete"\nexit\n`];
      }),
    ),
  );
export const cases = [
  ...fallbacks(WIDE_FAMILIES, [16, 32, 64]),
  ...fallbacks(FIXED_FAMILIES, [16]),
  ...fallbacks(WIDE_FAMILIES, [4]),
];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'SX_HEAVY_MEM=2G SX_HEAVY_SWAP=0 sx-queue add --name astra-i1253-own-$family-$n --priority 2 --dir "$root" -- timeout 180m bash "$root/run-job.sh" own-$family-$n node shapes.mjs "$root" "$family" "$n"',
      "R/astra-m4-i1253-review-evidence/queue-series.sh:6",
    ],
    [
      'SX_HEAVY_MEM=2G SX_HEAVY_SWAP=0 sx-queue add --name astra-i1253-rebased-$family --priority 2 --dir "$root" -- timeout 180m bash "$root/run-job.sh" rebased-$family node shapes.mjs "$root/recheck" "$family" 4',
      "R/astra-m4-i1253-review-evidence/queue-recheck.sh:11",
    ],
    [
      'SX_HEAVY_MEM=2G SX_HEAVY_SWAP=0 sx-queue add --name astra-i1253-own-$family-4 --priority 2 --dir "$root" -- timeout 180m bash "$root/run-job.sh" own-$family-4 node shapes.mjs "$root" "$family" 4',
      "R/astra-m4-i1253-review-evidence/queue-own-quick.sh:5",
    ],
  ],
  sources: 54,
  sha256: "6f22a69b6464ee40381766bba6857eab1ae1d97e76517dc2f59cd02bbb4f7307",
};
