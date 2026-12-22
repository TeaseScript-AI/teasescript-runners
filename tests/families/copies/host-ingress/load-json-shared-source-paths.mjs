// #1188: its 112 own cases (`make-cases.py:5-24`: seven shapes over load or fromJson, depth 0 or 2, flipped and
// reversed or not), as `cases/own.json` holds them, analysed by `probe/keptseq2.mjs`.
// make-cases.py's seven shapes: [name, its line before the rows, each row's own and peer side, how a row holds them]
const SHAPES = [
  ["three-contributors", () => [], (read, i, d) => [read(`c${i}`, d), "peer"]],
  [
    "one-owner-two-paths",
    () => [],
    (read, i, d) => [
      `{left:${read(`l${i}`, "good")},right:${read(`r${i}`, d)}}`,
      "{left:peer,right:peer}",
    ],
  ],
  [
    "shared-value-two-positions",
    (read) => [`let shared=${read("shared", "good")}`],
    (read, i, d) => [`{left:shared,right:${read(`r${i}`, d)}}`, "{left:peer,right:shared}"],
  ],
  [
    "literal-beside-copy",
    () => [],
    (read, i, d) => [`{own:${read(`c${i}`, d)},copy:alias}`, "{own:alias,copy:peer}"],
  ],
  [
    "dict-computed-key",
    () => ['let key:string="first"'],
    (read, i, d) => [read(`c${i}`, d), "peer"],
    "dict",
  ],
  ["set-element", () => [], (read, i, d) => [read(`c${i}`, d), "peer"], "set"],
  [
    "grafted-shared-source",
    (read) => [`let source={value:${read("shared", "good")}}`],
    (read, i, d) => [`{at:source.value,own:${read(`c${i}`, d)}}`, "{at:peer,own:peer}"],
  ],
];
const HOLDERS = {
  list: (a, b) => `[${a},${b}]`,
  dict: (a, b) => `dict{[key]:${a},second:${b}}`,
  set: (a, b) => `set[${a},${b}]`,
};
// each over load or fromJson, the values at depth 0 or 2, the own side first or last, the rows in order or reversed
const SHARED_SOURCES = [
  ["load", (key, value) => `load("${key}",default:${value})`],
  ["fromJson", (key, value) => `fromJson(hostValue,default:${value},files:false)`],
].flatMap(([ingress, read]) =>
  [0, 2].flatMap((depth) =>
    [0, 1].flatMap((flip) =>
      [0, 1].flatMap((reverse) =>
        SHAPES.map(([shape, before, row, holder = "list"]) => {
          const at = (value) => (depth ? `{nest:{deep:{x:${value}}}}` : `{x:${value}}`);
          const rows = ["good", "bad", "other"].map((value, i) => {
            const [own, peer] = row(read, i, value);
            return `let row${i}=${flip ? HOLDERS[holder](peer, own) : HOLDERS[holder](own, peer)}`;
          });
          return [
            `${shape}/${ingress}/depth${depth}/flip${flip}/reverse${reverse}`,
            [
              "let atom:integer=13",
              `let peer=${at("atom")}`,
              `let good=${at("1")}`,
              `let bad=${at('"wrong"')}`,
              `let other=${at("true")}`,
              "let alias=peer",
              ...before(read),
              ...(reverse ? rows.reverse() : rows),
              "exit",
              "",
            ].join("\n"),
          ];
        }),
      ),
    ),
  ),
);
export const cases = SHARED_SOURCES;

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "env TOUCH_ORACLE=0 node probe/keptseq2.mjs <trees>/main cases/own.json out/own-main.jsonl",
      "R/astra-m4-i1188-pr-review-r2-evidence/full-evidence.tar.gz!out/own-main.status.json:1",
    ],
  ],
  sources: 112,
  sha256: "36688a8d92494f1b8742a430e9822a64a85cc0be30c45aaecd790b1468e86a8d",
};
