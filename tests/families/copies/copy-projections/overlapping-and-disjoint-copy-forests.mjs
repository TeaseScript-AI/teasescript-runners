// forest-disjoint-deep, forest-overlap-prefix and related fixed cases: F1's work shapes of those names, at 8.
import { shapes } from "./mixed-field-nested-and-local-copy-projections.mjs";

export const cases = [
  "forest-disjoint-deep",
  "forest-overlap-prefix",
  "forest-overlap-ancestor",
  "forest-alternating-levels",
  "shared-literals-projected",
  "shared-locals-under-wrap",
].map((name) => [name, [{ path: "main.tease", source: shapes[name](8) + "\n" }]]);
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node overlap-cases.mjs", "R/astra-m4-f1-review-r2-evidence/overlap-cases.json:1"]],
  sources: 6,
  sha256: "dd87924998c77655ccbee01b8a80738d6c93eab7ae4d79943a687d597e3fdc90",
};
