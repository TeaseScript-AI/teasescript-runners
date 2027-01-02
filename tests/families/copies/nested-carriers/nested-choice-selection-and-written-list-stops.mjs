// #1405: the ten retained wrapper families (`probe/families.mjs`) at the sizes of the stop-set run
// (`queue-stopsets.sh`).
// The families are the G3 publication run's shapes, built once there.
import { shapes as families } from "./nested-selection-choice-and-typed-empty-lists.mjs";

export { families };
export const shapes = families;
export const sizes = [1, 2, 4, 8, 16];
export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'q 3G g3fam "timeout 120m node $S $tree/dist g3families:1,2,4,8,16 $O/g3fam.jsonl"',
      "D/1405/3627aa0f4/probe/queue-stopsets.sh:10",
    ],
  ],
  sources: 50,
  sha256: "698a3e11089617973927584718a02ae4f8c8b1f73069c7f26a0cccd63410ef1a",
};
