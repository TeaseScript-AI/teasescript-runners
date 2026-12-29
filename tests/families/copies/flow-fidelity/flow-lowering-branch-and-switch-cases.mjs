// spike 4's execution-fidelity programs (the graph against the lowering), as its validator builds them; 3a checkpoint
// 9. The four that use the removed fallback form or call a label do not resolve on `main` (TSP001, TSV057) and are
// dropped: the validator compared runs, not parses.
import { cases as later } from "./flow-lowering-called-file-handlers-and-globs.mjs";

// spike 5's programs but the six spike 4 did not build or dropped
const ABSENT = new Set([
  "if-ask",
  "repeat-2-plain",
  "repeat-1",
  "function-end",
  "handler-end-in-called-file",
  "sol-glob-call",
]);
export const cases = later.filter(([name]) => !ABSENT.has(name));

// the globals the recorded run passed
export const globals = ["hostValue", "hostFlag", "hostText", "hostList", "hostDict"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node validate.mjs <dist>", "R/3a-newcore/checkpoint-9/spike4/README.md:25"]],
  sources: 44,
  sha256: "0bfbf57148f8f014f7f7488479ed3d433463fe6f4f85ff5bc75582eed1892982",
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
  ],
};
