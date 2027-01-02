// #1405: the ten retained wrapper families (`probe/families.mjs`) at the sizes of the series run (`run-evidence.sh`).
// The families are the G3 publication run's shapes, built once there.
import { shapes as families } from "./nested-selection-choice-and-typed-empty-lists.mjs";

export { families };
export const shapes = families;
export const sizes = [64, 128];
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node $P/series.mjs $tree/dist $O/series-$label.jsonl 64,128 $F, F the ten families of line 10 (deep-wrapper-reads, nested-selection-variable, nested-choice-variable, nested-selection-literal, nested-choice-literal, typed-empty, typed-empty-copy, typed-literal, typed-literal-copy-read, typed-unwritten-literal)",
      "D/1405/3627aa0f4/probe/run-evidence.sh:11",
    ],
  ],
  sources: 20,
  sha256: "f3abf4b4f27d18873349687e8c3eddf118024f4966f6492ffea817418c6382a4",
};
