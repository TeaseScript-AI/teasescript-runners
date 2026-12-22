// reversed destinations and containment controls; #1188 (`focus.py`).
import { cases as matrix } from "./reversed-rejected-and-nested-copy-matrix.mjs";

// The reversed matrix holds the reversed and form2 programs but the two dict destinations, and the captured ones
// below: they are read from it by its names, which spell form2's flags `False` and `True` and the captured `false`
// and `true`.
const fromMatrix = (name) => matrix.find((c) => c[0] === name)[1];
const FLAGS = ["False", "True"];
const generated = [
  ...["integer", "integer | string"].flatMap((domain) =>
    ["direct", "projection", "dict", "property"].map((shape) => [
      `reversed/${domain}/${shape}`,
      shape === "dict"
        ? `let sample:${domain}=29\nlet parcel={weight:sample}\nlet damaged=dict{a:{weight:false},b:parcel}\nlet outcome=parcel\noutcome=damaged.values.first\nexit\n`
        : fromMatrix(`reversed/${domain}/${shape}`),
    ]),
  ),
  ...["integer", "integer | string"].flatMap((written) =>
    FLAGS.flatMap((order) =>
      FLAGS.map((wrapper) => [
        `form2/${written}/${order.toLowerCase()}/${wrapper.toLowerCase()}`,
        fromMatrix(`form2/${written}/${order}/${wrapper}`),
      ]),
    ),
  ),
  ...["integer | string", "integer | string | boolean", "number"].flatMap((union) =>
    ["83", "false", '"live"'].flatMap((start) =>
      ["83", "false", '"live"'].map((extra) => [
        `bare/${union}/${start}/${extra}`,
        [
          `let written:${union}=83`,
          "let annotated={v:written,tag:1}",
          `let inside={v:${start},tag:false}`,
          "inside=annotated",
          "let outer=inside",
          `outer={v:${extra},tag:false}`,
          "let result=[inside,outer]",
          "exit\n",
        ].join("\n"),
      ]),
    ),
  ),
];
export const checks = ["publication"];

// The spellings its parity and mutation runs recorded (`parity.json`, `mutation.json`) that its focus.json no longer
// holds.
const captured = [
  ...["direct", "record", "deadcell"].map((route) => `cycle/string/False/none/${route}`),
  ...FLAGS.map((flag) => `contain/narrow/integer | string/integer/${flag}`),
  ...FLAGS.flatMap((a) =>
    FLAGS.flatMap((b) =>
      ["named", "alias", "fresh"].map((peer) => `live/record/${a}/${b}/${peer}`),
    ),
  ),
].map((name) => [name, fromMatrix(name.replaceAll("False", "false").replaceAll("True", "true"))]);
// the run's inputs with the default globals its capture adds
const captured2 = [
  ["reversed/integer/direct", fromMatrix("reversed/integer/direct"), ["hostValue"]],
  ["cycle/string/False/none/direct", fromMatrix("cycle/string/false/none/direct"), ["hostValue"]],
];
export const cases = [...generated, ...captured, ...captured2];

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "python3 probe-queue.py focus full",
      "R/astra-m4-i1188-design-recheck-r4-evidence/REPRODUCE.md:28",
    ],
    [
      "same cap and Node 24.18.0: `node compile.mjs <scratch> out/public.json`, exit 0. `out/public.json` distinguishes",
      "R/astra-m4-i1188-design-recheck-r4-evidence/REPRODUCE.md:57",
    ],
    [
      "python3 extra-queue.py parity",
      "R/astra-m4-i1188-design-recheck-r4-evidence/REPRODUCE.md:32",
    ],
    [
      "python3 extra-queue.py mutation",
      "R/astra-m4-i1188-design-recheck-r4-evidence/REPRODUCE.md:33",
    ],
  ],
  sources: 62,
  sha256: "7d36be2a3e2a6a3d3b1606f2d7ec3dbb6ee435a289b15479d16e3a9886e8aeba",
};
