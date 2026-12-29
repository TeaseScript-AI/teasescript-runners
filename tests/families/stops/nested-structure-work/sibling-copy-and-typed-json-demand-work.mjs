// S8c: sibling copies and a typed parse at 64 and 128.
import { shapes } from "./nested-default-copy-and-spine-stop-work.mjs";

// the growth module's shapes, without its final newline
export const cases = [
  ["siblingCopies", 64],
  ["siblingCopies", 128],
  ["typedParse", 64],
  ["typedParse", 128],
].map(([shape, n], i) => [`086-0-${i + 1}`, shapes[shape](n).slice(0, -1)]);

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "| `node cost-sites.mjs` | retained-text charge attribution |",
      "R/astra-m4-s8c-review-evidence/README.md:22",
    ],
  ],
  sources: 4,
  sha256: "df93dd2bd44247b78fec6cfdbad9b85c008b4ffb2912b853d4a550ce075a3cd9",
};
