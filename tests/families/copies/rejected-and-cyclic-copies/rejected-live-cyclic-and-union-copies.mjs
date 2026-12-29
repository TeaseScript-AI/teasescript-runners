// #1188: the rejected, live, cycle, union and oracle families of its `generate.py` (145 cases), analysed by its
// `run.mjs`.
const lines = (...parts) => [...parts, "exit", ""].join("\n");
const range = (n) => Array.from({ length: n }, (_, i) => i);
const declared = (name, type, value) =>
  type === "inferred" ? `let ${name}=${value}` : `let ${name}:${type}=${value}`;
// the first value of a list, a dict or a list inside a record, holding the parcel and a rejected record, the rejected
// one first or second, read through two copies into each sink
const REJECTS = ["integer", "integer | string", "inferred"].flatMap((type) =>
  [true, false].flatMap((badFirst) =>
    [
      ["list", (a, b) => `[${a},${b}]`, ".first"],
      ["dict", (a, b) => `dict{left:${a},right:${b}}`, ".values.first"],
      ["record", (a, b) => `{inside:[${a},${b}]}`, ".inside.first"],
    ].flatMap(([container, holding, read]) => {
      const bad = '{meta:{score:false},label:"ok"}';
      const broken = badFirst ? holding(bad, "parcel") : holding("parcel", bad);
      return [
        ["list", ["let final=[picked.meta,parcel.meta]"]],
        ["reverse", ["let final=[parcel.meta,picked.meta]"]],
        ["assign", ["let final=picked.meta", "final=parcel.meta"]],
        ["field", ["let final={slot:picked.meta}", "final.slot=parcel.meta"]],
      ].map(([sink, out]) => [
        `astra-all::reject/${type}/${container}/${badFirst ? "True" : "False"}/${sink}`,
        lines(
          declared("count", type, "11"),
          'let parcel={meta:{score:count},label:"ok"}',
          `let broken=${broken}`,
          `let capsule={value:broken${read}}`,
          "let relay=capsule",
          "let picked=relay.value",
          ...out,
        ),
      ]);
    }),
  ),
);
// a live rejected cell beside the source in a grid of lists, dicts or records, read before or after it, with or
// without an unrelated mixed list
const LIVE = ["integer", "integer | string"].flatMap((type) =>
  [
    ["list", "[[{node:{score:false}}],[source]]", "grid.first.first.node"],
    ["dict", "[dict{a:{node:{score:false}}},dict{b:source}]", "grid.first.values.first.node"],
    ["record", "[{rows:[{node:{score:false}}]},{rows:[source]}]", "grid.first.rows.first.node"],
  ].flatMap(([container, grid, read]) =>
    [false, true].flatMap((sourceFirst) =>
      [false, true].map((irrelevant) => [
        `astra-all::live/${type}/${container}/${sourceFirst ? "True" : "False"}/${irrelevant ? "True" : "False"}`,
        lines(
          `let score:${type}=13`,
          "let source={node:{score:score}}",
          `let grid=${grid}`,
          ...(irrelevant ? ["let irrelevant=[false,42]"] : []),
          `let final=[${sourceFirst ? `source.node,${read}` : `${read},source.node`}]`,
        ),
      ]),
    ),
  ),
);
// a cycle of 2 to 4 copies fed a fitting and a conflicting record, its second copy changed in place or not, then that
// copy given a new record (`member`), a rejected list beside it (`foreign`), or neither
const CYCLES = [2, 3, 4].flatMap((n) =>
  [false, true].flatMap((changed) =>
    [
      ["none", []],
      ["member", ['r1={f:"wrong",g:"stable"}']],
      ["foreign", ["let rejected=[{f:false},origin]"]],
    ].map(([variant, after]) => [
      `astra-all::cycle/${n}/${changed ? "True" : "False"}/${variant}`,
      lines(
        "let exact:integer=19",
        'let origin={f:exact,g:"stable"}',
        'let other={f:1.75,g:"stable"}',
        "let inlet=origin",
        "inlet=other",
        "let r0=inlet",
        ...range(n - 1).map((i) => `let r${i + 1}=r${i}`),
        `r0=r${n - 1}`,
        ...(changed ? ['r1.g="still"'] : []),
        ...after,
        `let envelope={tail:r${n - 1}}`,
        "let final=[other,envelope.tail]",
      ),
    ]),
  ),
);
// two records of conflicting types copied into each other in either order, then one stored, the pair rebound, or
// both, read directly or through a record
const WHOLE = [false, true].flatMap((rightFirst) =>
  [false, true].flatMap((boxed) =>
    [
      ["own", ["right.g=2"]],
      ["outside", ["let next=left", "left=next"]],
      ["both", ["right.g=2", "let next=left", "left=next"]],
    ].map(([variant, after]) => [
      `astra-all::whole/${rightFirst ? "True" : "False"}/${boxed ? "True" : "False"}/${variant}`,
      lines(
        "let nvalue:integer=23",
        'let wordvalue:string="s"',
        "let left={f:nvalue,g:0}",
        "let right={f:wordvalue,g:0}",
        ...(rightFirst ? ["right=left", "left=right"] : ["left=right", "right=left"]),
        ...after,
        "let box={a:left,b:right}",
        `let final=${boxed ? "[box.a,box.b]" : "[left,right]"}`,
      ),
    ]),
  ),
);
// a declared seed's copy `mix` overwritten by a record of each value, the seed kept beside it, read at the root or
// nested
const UNIONS = ["integer | string", "integer"].flatMap((type) =>
  ["31", '"s"', "false", "2.25"].flatMap((value) =>
    [
      ["root", ["let echo=mix", "let final=[seed,echo]"]],
      ["nested", ["let outer={deep:mix}", "let echo=outer.deep", "let final=[echo,seed]"]],
    ].map(([shape, read]) => [
      `astra-all::union/${type}/${value}/${shape}`,
      lines(
        `let declared:${type}=31`,
        "let seed={v:declared}",
        `let source={v:${value}}`,
        "let mix=seed",
        "mix=source",
        ...read,
      ),
    ]),
  ),
);
export const cases = [
  ...REJECTS,
  ...LIVE,
  ...CYCLES,
  ...WHOLE,
  ...UNIONS,
  [
    "astra-all::oracle/plain",
    'let n:integer=41\nlet good={score:n}\nlet bad={score:"no"}\nlet pair=[good,bad]\nexit\n',
  ],
  [
    "astra-all::oracle/union",
    "let n:integer | string=41\nlet good={score:n}\nlet bad={score:false}\nlet pair=[good,bad]\nexit\n",
  ],
  [
    "astra-all::oracle/fitting",
    "let n:integer | string=41\nlet good={score:n}\nlet bad={score:44}\nlet pair=[good,bad]\nexit\n",
  ],
];

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'node "$review_root/run.mjs" "$review_root/$variant-d93-review" "$review_root/cases/$family.json" "$review_root/out/$family-$variant-$order.jsonl" "$order" > "$review_root/out/$family-$variant-$order.log" 2>&1',
      "R/astra-m4-i1188-design-recheck-r3-evidence/run-one.sh:6",
    ],
  ],
  sources: 145,
  sha256: "08cc33346ea03c52c3805aa051a4e704254399cfaf90d547309cb987aaa42ecb",
};
