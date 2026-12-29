// #1188: the independent cases of its `generate.py` (128 rejection forms, 72 cycles, 12 nested copied-collection
// cells), run by its `run.mjs`. Its witness collection comes from earlier runs and is not copied.
const lines = (...parts) => [...parts, "exit", ""].join("\n");
const range = (n) => Array.from({ length: n }, (_, i) => i);
// each declared type with the conflicting value its rejection forms write
const REJECTED = [
  ["integer", "3", '"bad"'],
  ["integer | string", "3", "false"],
  ["string", '"ok"', "true"],
  ["integer | boolean", "3", '"bad"'],
];
// how the conflicting value reaches `recv`
const FORMS = [
  ["literal", (bad) => [`let bad=[{f:${bad}},src]`, "let recv=bad.first"]],
  ["add", (bad) => [`let bad=[{f:${bad}}]`, "bad.add(src)", "let recv=bad.first"]],
  ["assign", (bad) => [`let recv={f:${bad}}`, "recv=src"]],
  ["field", (bad) => [`let obj={box:{f:${bad}}}`, "obj.box=src", "let recv=obj.box"]],
  ["nestedcell", (bad) => [`let bad=[{box:{f:${bad}}},{box:src}]`, "let recv=bad.first.box"]],
  [
    "ret",
    (bad) => [
      "function chooseValue(flag:boolean) {",
      `if flag { return {f:${bad}} }`,
      "return src",
      "}",
      "let recv=chooseValue(true)",
    ],
  ],
  ["parameter", (bad) => [`function use(x={f:${bad}}) { return x }`, "let recv=use(src)"]],
  [
    "emptydead",
    (bad) => [
      `let recv={f:${bad}}`,
      "recv=src",
      "let reject=[recv,src]",
      "let isolated=reject.last",
      "",
    ],
  ],
];
const SINKS = [
  ["join", ["let out=[recv,src]"]],
  ["reverse", ["let out=[src,recv]"]],
  ["place", ["let out=recv", "out=src"]],
  ["wrapped", ["let one={nest:recv}", "let two={nest:src}", "let out=[one,two]"]],
];
const REJECTIONS = REJECTED.flatMap(([type, value, bad]) =>
  FORMS.flatMap(([form, reach]) =>
    SINKS.map(([sink, out]) => [
      `sol-own::${form}/${type.replaceAll(" ", "")}/${sink}`,
      lines(`let typed:${type}=${value}`, "let src={f:typed}", ...reach(bad), ...out),
    ]),
  ),
);
// a cycle of 2 or 3 copies, fed each way (`SECOND`: the second type's value), then given the second value
const FEEDERS = [
  ["fed", ["let base=src", "base=alt", "let r0=base"]],
  ["whole", ["let r0=src", "let r1=alt"]],
  ["field", ["let r0={box:src}"]],
  ["direct", ["let r0={f:SECOND}"]],
  ["late", ["let r0=alt", "let r1=alt"]],
  ["host", ["let r0=hostValue", "r0=src"]],
];
const CYCLES = [
  ["integer", "3", "string", '"bad"'],
  ["integer", "3", "number", "1.25"],
  ["integer | string", "3", "boolean", "true"],
].flatMap(([first, firstValue, second, secondValue]) =>
  [2, 3].flatMap((n) =>
    FEEDERS.flatMap(([feeder, start]) => {
      const fed = start.filter((line) => line.startsWith("let r")).length;
      const box = feeder === "field" ? ".box" : "";
      const body = [
        `let first:${first}=${firstValue}`,
        `let second:${second}=${secondValue}`,
        "let src={f:first}",
        "let alt={f:second}",
        ...start.map((line) => line.replace("SECOND", secondValue)),
        ...range(n - fed).map((i) => `let r${fed + i}=r${fed + i - 1}`),
        ...range(n).map((i) => `r${i}=r${(i + 1) % n}`),
        `r0${box}=alt`,
        `let recv=r${n - 1}${box}`,
      ];
      return [
        ["join", ["let out=[src,recv]"]],
        ["place", ["let out=src", "out=recv"]],
      ].map(([sink, out]) => [
        `sol-own::cycle/${first.replaceAll(" ", "")}-vs-${second}/${n}/${feeder}/${sink}`,
        lines(...body, ...out),
      ]);
    }),
  ),
);
// a copied collection cell in three shapes, read four ways
const CELLS = [
  ["object", "[{box:{f:true}},{box:seed}]", ".box"],
  ["list", "[[{f:true}],[seed]]", ".first"],
  ["double", "[{a:{box:{f:true}}},{a:{box:seed}}]", ".a.box"],
].flatMap(([shape, bad, cell]) =>
  [
    ["first", [], "bad.first"],
    ["last", [], "bad.last"],
    ["copy", ["let tmp=bad"], "tmp.first"],
    ["field", ["let holder={bag:bad}"], "holder.bag.first"],
  ].map(([read, first, path]) => [
    `sol-own::cell/${shape}/${read}`,
    lines(
      "let token:integer | string=3",
      "let seed={f:token}",
      `let bad=${bad}`,
      ...first,
      `let out=[${path}${cell},seed]`,
    ),
  ]),
);
export const cases = [...REJECTIONS, ...CYCLES, ...CELLS];

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'sx-queue add --priority 2 --name "sol-r4-$tree-$cases" --dir "$PWD" -- bash -c "systemd-run --user --scope --quiet --unit=sol-r4-$tree-$cases-\\$\\$ -p MemoryMax=4G -p MemorySwapMax=0 timeout 3600 node run.mjs \\<evidence>/trees/$tree $cases.json $cases-$tree.jsonl > $cases-$tree.log 2>&1; code=\\$?; echo exit=\\$code >> $cases-$tree.log; exit \\$code"',
      "<evidence>/sol-r4/queue.sh:9",
    ],
  ],
  sources: 212,
  sha256: "643e4e3e26065068a8cd54ef969f42db4c4e25a86a7c01cebac3561b7e06d0eb",
};
