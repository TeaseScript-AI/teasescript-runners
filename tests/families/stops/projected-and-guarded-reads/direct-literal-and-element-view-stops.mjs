// direct, literal-list and related fixed cases; #1165 (`views.mjs`).
import { cases as matrix } from "../consumer-and-diagnostic-interactions/stopped-collection-check-witness-matrix.mjs";

const witnesses = new Map(matrix);
export const cases = [
  [
    "direct",
    "let quantity = 8.0\nif quantity is integer { quantity = 3.5\nlet observed: number = quantity\nsay quantity }\nexit",
  ],
  ["literal-list", witnesses.get("rv-retained-list")],
  ["literal-object", witnesses.get("rv-retained-object")],
  ["literal-union", witnesses.get("rv-union-list")],
  ["literal-nullable", witnesses.get("rv-nullable-object")],
  ["copy", "let source = 8.0\nlet quantity = source\nsay quantity\nexit"],
  ["union", "let quantity: integer | boolean = 3\nsay quantity\nexit"],
  ["nullable", "let quantity: integer? = 3\nsay quantity\nexit"],
];
export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ['node <evidence>/probe/"$kind".mjs "$name" "$mode"', "R/astra-m4-s8b-r6-evidence/job.sh:8"],
  ],
  sources: 8,
  sha256: "035b63e4cf00be4a84cd9ba1907f6668378efa2dc913ca347e99e4444f591ae4",
};
