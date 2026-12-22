// #1249: its typed cases and minimal witnesses, as `typed.json` and `minimal.json` hold them, run by `detail.mjs`.
// `typed.json`: each written side, nested or not, in either order, joined in a list, a dictionary or a store, then
// unused, read or written
const typed = (() => {
  const cases = [];
  for (const side of ["left", "right", "both"])
    for (const nested of [false, true])
      for (const reversed of [false, true])
        for (const [form, made, at] of [
          ["list", (x, y) => `let xs=[${x},${y}]`, "xs[0]"],
          ["dict", (x, y) => `let xs=dict{a:${x},b:${y}}`, 'xs["a"]'],
          ["store", (x, y) => `let xs=${x}\nxs=${y}`, "xs"],
        ])
          for (const use of ["none", "read", "write"]) {
            const wrap = (v) => (nested ? `{inner:${v}}` : v);
            const field = nested ? ".tone.inner" : ".tone";
            const [x, y] = reversed ? ["b", "a"] : ["a", "b"];
            const lines = [
              "let n:integer=1",
              'let s:string="bad"',
              `let a={tone:${wrap(side === "right" ? "1" : "n")}}`,
              `let b={tone:${wrap(side === "left" ? '"bad"' : "s")}}`,
              made(x, y),
              ...(use === "read"
                ? [`say ${at}${field}`]
                : use === "write"
                  ? [`${at}${field}=1`]
                  : []),
              "exit",
            ];
            const flag = (v) => (v ? "True" : "False");
            cases.push([
              `typed/${side}/${flag(nested)}/${flag(reversed)}/${form}/${use}`,
              lines.join("\n") + "\n",
            ]);
          }
  return cases;
})();
export const cases = [
  ...typed,
  [
    "list-unread",
    'let n: integer = 1\nlet a = {n: n}\nlet b = {n: "text"}\nlet xs = [a, b]\nexit\n',
  ],
  [
    "list-read",
    'let n: integer = 1\nlet a = {n: n}\nlet b = {n: "text"}\nlet xs = [a, b]\nsay xs[0].n\nexit\n',
  ],
  [
    "list-store",
    'let n: integer = 1\nlet a = {n: n}\nlet b = {n: "text"}\nlet xs = [a, b]\nxs[0].n = 1\nexit\n',
  ],
  [
    "place-unread",
    'let s: string = "text"\nlet a = {n: 1}\nlet b = {n: s}\nlet copy = a\ncopy = b\nexit\n',
  ],
  [
    "place-read",
    'let s: string = "text"\nlet a = {n: 1}\nlet b = {n: s}\nlet copy = a\ncopy = b\nsay copy.n\nexit\n',
  ],
];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'node detail.mjs "$review_tree" typed.json out/typed-new.jsonl',
      "R/astra-m4-i1249-review-evidence/REPRODUCE.md:20, R/astra-m4-i1249-review-evidence/jobs.json#<evidence>/5-20261028213104479642384-astra1293-typed-head.job:4, R/astra-m4-i1249-review-evidence/jobs.json#<evidence>/5-20261028213104486077326-astra1293-typed-base.job:4",
    ],
    [
      'node detail.mjs "$review_tree" minimal.json out/minimal-new.jsonl',
      "R/astra-m4-i1249-review-evidence/REPRODUCE.md:21, R/astra-m4-i1249-review-evidence/jobs.json#<evidence>/5-20261028213329128514919-astra1293-minimal-head.job:4, R/astra-m4-i1249-review-evidence/jobs.json#<evidence>/5-20261028213329134925756-astra1293-minimal-base.job:4",
    ],
  ],
  sources: 113,
  sha256: "8eaf6ca654639b3a820991afa728c493f534ceb528a69cb8cffda4a58fe9fedc",
};
