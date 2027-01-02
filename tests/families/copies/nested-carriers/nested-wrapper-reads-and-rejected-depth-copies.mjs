// G3 part 3: the kept-set oracle's programs, `cases.mjs`'s 132 with the wrapper depths it appends, and the `MORE=1`
// run's rejected depths.
import { cases as wrapperCases } from "./wrapper-path-depth-and-typed-leaf-cases.mjs";

const wrapped = (value, depth) => "{q:".repeat(depth) + value + "}".repeat(depth);
export const cases = [
  // the 132 of `cases.mjs`, as the wrapper-path generator builds them
  ...wrapperCases.map(([, source], i) => [`default-${i + 1}`, source]),
  // the depths it appends: two seeds wrapped 0 to 3 deep, joined in each order, unchanged or one side's payload
  // replaced
  ...[0, 1, 2, 3]
    .flatMap((depth) =>
      ["left, right", "right, left"].flatMap((order) =>
        ["", "left.payload = {v: 2}\n", 'right.payload = {v: "changed"}\n'].map(
          (store) =>
            `let seedA=${wrapped("{v:1}", depth)}\nlet seedB=${wrapped('{v:"wrong"}', depth)}\nlet left={payload:seedA}\nlet right={payload:seedB}\n${store}let both=[${order}]\nlet copy=both\nsay copy\nexit\n`,
        ),
      ),
    )
    .map((source, i) => [`default-${133 + i}`, source]),
  // `MORE=1`'s rejected depths: a wrapped root and a differing sibling in each order, read into a copy, stored first
  // or not
  ...[1, 2, 3]
    .flatMap((depth) =>
      [(other) => `${other}, origin`, (other) => `origin, ${other}`].flatMap((order) =>
        ["", "target=4\n"].map(
          (store) =>
            `let seed: integer=7\nlet source=${wrapped("seed", depth)}\nlet wrapper={root:source}\nlet origin=wrapper.root\nlet rejected=[${order(wrapped('"different"', depth))}]\nlet target=origin\n${store}target=rejected.first\nexit\n`,
        ),
      ),
    )
    .map((source, i) => [`more-${i + 1}`, source]),
];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node kept-oracle.mjs kept.json", "R/astra-m4-g3-p3-review-evidence/README.md:17"],
    ["MORE=1 node kept-oracle.mjs kept-more.json", "R/astra-m4-g3-p3-review-evidence/README.md:18"],
  ],
  sources: 168,
  sha256: "8f542e9e9d9f57dca2ace7c78ed1752cb8db4b1c580560964a5504f25378ef7b",
};
