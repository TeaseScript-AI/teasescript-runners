// #1359 contract roles: the ten design shapes `sample.mjs` took (the first ten of `design-shapes.mjs`, all from
// `order-shapes.mjs`) at 8 and 16, as `run.sh` ran them in each tie mode.

// The joins area's peer-set generator's first ten shapes are these ten, in the same order: read from there.
import { shapes as orderShapes } from "../../joins/peer-orders-and-leaves/peer-set-orders-and-subset-windows.mjs";

// sample.mjs
export const shapes = Object.fromEntries(Object.entries(orderShapes).slice(0, 10));
export const sizes = [8, 16];
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue", "otherHost"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'ROLE_TIE_PROBE="$mode" node --import ./tie-hook.mjs ./spot.mjs <evidence>/head-60dab8ff3 "$mode-sample.jsonl" shapes ./sample.mjs 8,16 2> "$mode-sample.stats"',
      "R/astra-m4-contract-roles-design-review-evidence/probes/run.sh:4",
    ],
  ],
  sources: 14,
  sha256: "43579d6e73649abb9fd76f5426aa020afacfb0d6020f14a1066b10ec437a6d21",
};
