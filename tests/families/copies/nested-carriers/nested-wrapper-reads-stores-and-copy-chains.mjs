// G3 part 3: its 132 cases (`cases.mjs`) and the traced program its clean trace adds (`clean-trace.mjs`).
import { cases as wrapperCases } from "./wrapper-path-depth-and-typed-leaf-cases.mjs";

export const cases = [
  // the 132 of `cases.mjs`, as the wrapper-path generator builds them
  ...wrapperCases.map(([, source], i) => [`clean-trace-j0-input${i + 1}`, source]),
  [
    "clean-trace-j0-input133",
    "let seed:integer=1\nlet root={f:seed}\nlet a0={q:root}\nlet a1={q:a0}\nlet a2={q:a1}\nlet out=a2.q.q.q.f\nexit\n",
    ["hostValue"],
  ],
];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node clean-trace.mjs /stub/out", "R/astra-m4-g3-p3-review-evidence/README.md:16"]],
  sources: 133,
  sha256: "b7f209c7763d12498fa8219d269544848a00af3443f174611cba0a339c36b9f5",
};
