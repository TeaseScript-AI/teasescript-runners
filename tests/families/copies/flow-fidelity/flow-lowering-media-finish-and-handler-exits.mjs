// spikes 7 to 13's execution-fidelity programs (the graph against the lowering, and its mutants): their seven
// validators (`validate7.mjs` to `validate13.mjs`) build the same 57, so one module stands for their runs; 3a
// checkpoint 9. The seven that use the removed fallback form or call a label do not resolve on `main` (TSP001, TSV057)
// and are dropped: the validators compared runs.
import { cases as later } from "./flow-lowering-nonreturning-and-glob-control.mjs";

// spike 14's programs but the sixteen these spikes did not build or dropped
const ABSENT = new Set([
  "file-call-label",
  "callback-label",
  "sol-label-noreturn",
  "sol-label-return-top-exit",
  "g1-endless-self",
  "g1-block-end-live",
  "g1-block-end-dead-arm",
  "g1-block-end-uncalled",
  "g1-function-goto-exit",
  "g1-function-goto-end",
  "g1-glob-folders",
  "g1-switch-text",
  "g1-r426-after-nonreturning-function",
  "g1-r426-after-the-call",
  "g1-r426-function-after-the-call",
  "g1-r426-function-before-the-call",
]);
export const cases = later.filter(([name]) => !ABSENT.has(name));

// the globals the recorded run passed
export const globals = ["hostValue", "hostFlag", "hostText", "hostList", "hostDict"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "SX_HEAVY_CLASS=light sx-heavy $N validate7.mjs $D [--list] [--self-test] # the graph against the lowering, and its mutants",
      "R/3a-newcore/checkpoint-9/spike7/README.md:44",
    ],
    [
      "SX_HEAVY_CLASS=light sx-heavy $N validate8.mjs $D [--list] [--self-test] # the graph against the lowering, and its mutants",
      "R/3a-newcore/checkpoint-9/spike8/README.md:43",
    ],
    [
      '$H $N validate9.mjs $D > validate.txt 2>&1; echo "validate $? $(tail -1 validate.txt | cut -c1-160)"',
      "R/3a-newcore/checkpoint-9/spike9/tools/checks.sh:8",
    ],
    [
      '$H $N validate9.mjs $D --self-test > validate-selftest.txt 2>&1; echo "validate-selftest $? $(tail -1 validate-selftest.txt)"',
      "R/3a-newcore/checkpoint-9/spike9/tools/checks.sh:9",
    ],
    [
      '$H $N validate10.mjs $D > validate.txt 2>&1; echo "validate $? $(tail -1 validate.txt | cut -c1-160)"',
      "R/3a-newcore/checkpoint-9/spike10/tools/checks.sh:9",
    ],
    [
      '$H $N validate10.mjs $D --self-test > validate-selftest.txt 2>&1; echo "validate-selftest $? $(tail -1 validate-selftest.txt)"',
      "R/3a-newcore/checkpoint-9/spike10/tools/checks.sh:10",
    ],
    [
      '$H $N validate11.mjs $D > validate.txt 2>&1; echo "validate $? $(tail -1 validate.txt | cut -c1-160)"',
      "R/3a-newcore/checkpoint-9/spike11/tools/checks.sh:9",
    ],
    [
      '$H $N validate11.mjs $D --self-test > validate-selftest.txt 2>&1; echo "validate-selftest $? $(tail -1 validate-selftest.txt)"',
      "R/3a-newcore/checkpoint-9/spike11/tools/checks.sh:10",
    ],
    [
      '$H $N validate12.mjs $D > validate.txt 2>&1; echo "validate $? $(tail -1 validate.txt | cut -c1-160)"',
      "R/3a-newcore/checkpoint-9/spike12/tools/checks.sh:9",
    ],
    [
      '$H $N validate12.mjs $D --self-test > validate-selftest.txt 2>&1; echo "validate-selftest $? $(tail -1 validate-selftest.txt)"',
      "R/3a-newcore/checkpoint-9/spike12/tools/checks.sh:10",
    ],
    [
      '$H $N validate13.mjs $D > validate.txt 2>&1; echo "validate $? $(tail -1 validate.txt | cut -c1-160)"',
      "R/3a-newcore/checkpoint-9/spike13/tools/checks.sh:10",
    ],
    [
      '$H $N validate13.mjs $D --self-test > validate-selftest.txt 2>&1; echo "validate-selftest $? $(tail -1 validate-selftest.txt)"',
      "R/3a-newcore/checkpoint-9/spike13/tools/checks.sh:11",
    ],
  ],
  sources: 57,
  sha256: "649a665ee9c77fa95352d6882ba9554d220246abe8c49101e3be2bf96da4a9cb",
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
    [
      "0831b84d02412104125dcd5c1038067cc9e2b1a00f06bdde80af18ac2ba7ac89",
      "a media block played as a value in a file without `exit` (TSV052, #6844): the validator compared runs",
    ],
    [
      "f96c6675513ee84aac3161a0a43d00173a619aa3ca3fe4c0ffba5a73e5c8e67d",
      "a media block played as a value in a file without `exit` (TSV052, #6844): the validator compared runs",
    ],
  ],
};
