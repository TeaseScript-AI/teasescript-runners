// #1165 / S8 (`matrix.mjs`): the generated stop matrix, of which the sweeps ran the fourteen cases its cases.mjs
// selects.

import { cases as matrix } from "./consumer-position-and-value-stop-product.mjs";

// (probe/cases.mjs:47: one position in turn for each of fourteen shapes)
const picked = new Map(matrix);
export const cases = [
  "m-store-inferred-mixed-list",
  "m-store-written-mixed-set",
  "m-direct-mixed-dict",
  "m-argument-single-mixed-nested",
  "m-argument-multi-plain-list",
  "m-return-ingress-scalar",
  "m-condition-ingress-list",
  "m-selection-first-ingress-object",
  "m-selection-get-parse-scalar",
  "m-store-inferred-parse-list",
  "m-store-written-parse-object",
  "m-direct-load-scalar",
  "m-argument-single-copy-written",
  "m-argument-multi-copy-inferred",
].map((name) => [name, picked.get(name)]);
export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node sweep.mjs <case> <mode> for each of the fourteen m-* cases (job.sh run once per job jobs.txt names, as6-sweep-m-<case>-<mode>)",
      "R/astra-m4-s8b-r6-evidence/job.sh:8 and jobs.txt",
    ],
  ],
  sources: 14,
  sha256: "d3e986529a7985093ccb354e8d8836e30f8b28e7c778f0b3a9672134a1c16e31",
};
