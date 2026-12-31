// spike 5's execution-fidelity programs (the graph against the lowering), as its validator builds them; 3a checkpoint
// 9. The seven that use the removed fallback form or call a label do not resolve on `main` (TSP001, TSV057) and are
// dropped: the validator compared runs, not parses.
import { cases as later } from "./flow-lowering-handler-goto-and-media-start.mjs";

// spike 6's programs but the three spike 5 did not build
const ABSENT = new Set(["handler-goto", "media-statement", "media-expression"]);
export const cases = later.filter(([name]) => !ABSENT.has(name));

// the globals the recorded run passed
export const globals = ["hostValue", "hostFlag", "hostText", "hostList", "hostDict"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node validate5.mjs <dist> [--list]", "R/3a-newcore/checkpoint-9/spike5/README.md:36"],
  ],
  sources: 53,
  sha256: "6d38d04549b1bef88219145242f47137968e9e8d7c17bf2ef331a2d95325be88",
  dropped: [
    [
      "209fe5d79f877248e5668726e5a2a5cbe898df89af22c3848eb168ddcfa03c6a",
      "the removed fallback form (TSP001) or a call to a label (TSV057): the validator compared runs, not parses",
    ],
    [
      "8facf24f2fd0b3fffca0c951c21881b650e4dcbf4c6161c371f6a7384c1643e8",
      "the removed fallback form (TSP001) or a call to a label (TSV057): the validator compared runs, not parses",
    ],
    [
      "03f1587f61b18834f3a2f00763ad8bf4901dffd660180a95f9b85d1c8a13946a",
      "the removed fallback form (TSP001) or a call to a label (TSV057): the validator compared runs, not parses",
    ],
    [
      "8909d128ffb1d23da9b889120ffaee9fb8b9bd51c7d2e82d8f9fba375e48f878",
      "the removed fallback form (TSP001) or a call to a label (TSV057): the validator compared runs, not parses",
    ],
    [
      "4c0b9ea02f82c733cd7db0589865142e3d4ad26d5d53b9d09607071bbee0a75f",
      "the removed fallback form (TSP001) or a call to a label (TSV057): the validator compared runs, not parses",
    ],
    [
      "53d6fae6feee90c9e625f03d5a7fa06bf1d9418338f656154b5a73f9e2f79e45",
      "the removed fallback form (TSP001) or a call to a label (TSV057): the validator compared runs, not parses",
    ],
    [
      "d394287231f5bded707b1c74eb45f630b8291c111c7f9b8a857a5ed25d779059",
      "the removed fallback form (TSP001) or a call to a label (TSV057): the validator compared runs, not parses",
    ],
  ],
};
