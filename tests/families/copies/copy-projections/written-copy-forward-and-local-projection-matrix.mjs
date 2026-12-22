// #1188: F1 cases (5 written types, 5 values, 16 forms, the deduplicated forms and a three-file project) and two
// controls, `one-field` and `reverse-items`.
import { cases as forwardLocal } from "./forward-local-projection-and-work-controls.mjs";

export const cases = [
  // F1's 407 generated programs, the forward-local generator's first cases, under this run's names; this run wrote a
  // single main file as its text
  ...forwardLocal
    .slice(0, 407)
    .map(([name, files]) => [`astra::${name}`, files.length === 1 ? files[0].source : files]),
  [
    "astra::one-field",
    'let t:string="ok"\nlet root={spare:t}\nlet other={spare:1}\nlet a=[root,other]\nexit\n',
  ],
  [
    "astra::reverse-items",
    'let t:string="ok"\nlet root={spare:t}\nlet other={spare:1}\nlet a=[other,root]\nexit\n',
  ],
];

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node b1.mjs astra $H/main-c1d $H/proto9", "<evidence>/design-r1.md:438"]],
  sources: 409,
  sha256: "ebf4186b825995e14aa2937ca9195a2f7bd8ee4e57bda00e096fcaaa5ca7aaf5",
};
