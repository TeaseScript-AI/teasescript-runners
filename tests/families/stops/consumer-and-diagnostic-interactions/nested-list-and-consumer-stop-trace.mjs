// S8b: its 45 cases (`cases.mjs`) and the nested list scaling at 4 to 128 its trace appends (`trace.mjs`).
import { cases as recordValues } from "./record-values-in-set-list-and-dictionary-stops.mjs";

export const cases = [
  ...recordValues.map(([, source], i) => [`075-0-${i + 1}`, source]),
  // a list nested 4 to 128 deep
  ...[4, 8, 16, 32, 64, 128].map((depth, i) => [
    `075-0-${46 + i}`,
    `let nested = ${"[".repeat(depth)}3${"]".repeat(depth)}\nlet copied = nested\nlet sentinel: integer = hostValue\nexit\n`,
    ["hostValue"],
  ]),
];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["ROOT=<checkout> node trace.mjs", "R/astra-m4-s8b-r4-evidence/README.md:17"]],
  sources: 51,
  sha256: "0e16ff9755d019630b87fa50c254db9399759cc343c7d254f1cc58606cb3eab6",
};
