// #1188: the shapes of its recorded runs, at the runs' 64, 128 and 256: the candidate neighbours generate the same
// programs under the same names, so they are read from there in the order these runs took them.
import { cases as neighbours } from "./nested-diamonds-opaque-and-rejected-copy-neighbours.mjs";

const byName = new Map(neighbours.map((c) => [c[0], c]));
export const cases = [
  "nested-diamonds",
  "rejected-projections",
  "guarded-mixed-fan",
  "fed-cycle-fan",
  "opaque-cyclic-elements",
  "fed-cycle-plain",
  "fed-cycle-store",
  "acyclic-store",
  "opaque-cycle-place",
  "opaque-written-cycle-place",
].flatMap((name) => [64, 128, 256].map((n) => byName.get(`${name}@${n}`)));
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node probe/series-extra.mjs <tree> <shapes> 64,128,256 <out> <mode>, the scale runs",
      "R/sol-m4-i1188-held-nodes-r1-evidence/scale-*.sh and their results' headers",
    ],
  ],
  sources: 30,
  sha256: "b63f47a3ce0605da389a97339207319eebd30eecf896f8d86a92ae2a1b4d3ed3",
};
