// #1188: the witness sets w1, w2 and w3 (`cases/w1.json` to `w3.json`), each analysed by `probe/keptseq.mjs`
// (`probe/run-w1.sh`). Thirteen are the reversed matrix's p and u programs or the opaque run's ring, read from there.
import { cases as matrix } from "./reversed-rejected-and-nested-copy-matrix.mjs";
import { cases as opaque } from "./rejected-projections-and-opaque-values.mjs";

const sourceOf = (cases, name) => cases.find((c) => c[0] === name)[1];
export const cases = [
  ...[
    ["r1-union", "u/same-record"],
    ["r1-plain", "p/same-record"],
    ["r1-other-record", "p/other-written-record"],
    ["r1-other-literal", "p/other-literal"],
  ].map(([name, same]) => [`w1::${name}`, sourceOf(matrix, same)]),
  [
    "w1::r1-fixed-inner",
    'let unit:integer=7\nlet wide={f:unit}\nlet inner=[{f:"bad"},{f:"ok"}]\nlet result=[inner.first,wide]\nexit\n',
  ],
  ["w1::ring", sourceOf(opaque, "integer-ring-extra")],
  ...[
    "p/other-inferred-record",
    "p/other-written-reversed",
    "p/no-rejection-written",
    "u/other-written-record",
    "u/other-inferred-record",
    "u/other-literal",
    "u/other-written-reversed",
    "u/no-rejection-written",
  ].map((name) => [`w2::${name}`, sourceOf(matrix, name)]),
  [
    "w3::ring-fed",
    "let small:integer=7\nlet a={f:small}\nlet b={f:1.25}\nlet c={f:small}\nlet landing=a\nlanding=b\nlet mirror=landing\nlet transit=mirror\nmirror=transit\nlet result=[b,transit]\nexit\n",
  ],
  [
    "w3::ring-fed-3",
    "let small:integer=7\nlet a={f:small}\nlet b={f:1.25}\nlet c={f:small}\nlet landing=a\nlanding=b\nlet m1=landing\nlet m2=m1\nlet m3=m2\nm1=m3\nlet result=[b,m3]\nexit\n",
  ],
  [
    "w3::ring-fed-read",
    "let small:integer=7\nlet a={f:small}\nlet b={f:1.25}\nlet c={f:small}\nlet landing=a\nlanding=b\nlet mirror=landing\nlet transit=mirror\nmirror=transit\nlet result=[{g:b.f},{g:transit.f}]\nexit\n",
  ],
  [
    "w3::ring-whole",
    "let small:integer=7\nlet a={f:small}\nlet b={f:1.25}\nlet c={f:small}\nlet landing=a\nlanding=b\nlet mirror=landing\nlet transit=c\nmirror=transit\ntransit=mirror\nlet result=[b,transit]\nexit\n",
  ],
  [
    "w3::ring-whole-direct",
    "let small:integer=7\nlet a={f:small}\nlet b={f:1.25}\nlet c={f:small}\nlet mirror=a\nlet transit=c\nmirror=transit\ntransit=mirror\nmirror=b\nlet result=[b,transit]\nexit\n",
  ],
  [
    "w3::ring-fed-direct",
    "let small:integer=7\nlet a={f:small}\nlet b={f:1.25}\nlet c={f:small}\nlet mirror=a\nlet transit=mirror\nmirror=transit\nmirror=b\nlet result=[b,transit]\nexit\n",
  ],
  [
    "w3::ring-fed-place",
    "let small:integer=7\nlet a={f:small}\nlet b={f:1.25}\nlet c={f:small}\nlet landing=a\nlanding=b\nlet mirror=landing\nlet transit=mirror\nmirror=transit\nlet out=transit\nout=b\nexit\n",
  ],
  [
    "w3::ring-whole-place",
    "let small:integer=7\nlet a={f:small}\nlet b={f:1.25}\nlet c={f:small}\nlet mirror=a\nlet transit=c\nmirror=transit\ntransit=mirror\nmirror=b\nlet out=transit\nout=b\nexit\n",
  ],
  [
    "w3::ring-control",
    "let small:integer=7\nlet a={f:small}\nlet b={f:1.25}\nlet c={f:small}\nlet landing=a\nlet mirror=landing\nlet transit=mirror\nmirror=transit\nlet result=[b,transit]\nexit\n",
  ],
];

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "SX_HEAVY_MEM=4G SX_HEAVY_SWAP=0 sx-heavy timeout 600 node probe/keptseq.mjs $PWD/$tree <evidence>/cases/$set.json <evidence>/out/$set-$tree.jsonl > <evidence>/out/$set-$tree.log 2>&1",
      "<evidence>/probe/run-w1.sh:7",
    ],
  ],
  sources: 23,
  sha256: "550cf195825a8ae116908f76d72c9d4e13bd05ffa81e44082341989bf8872de5",
};
