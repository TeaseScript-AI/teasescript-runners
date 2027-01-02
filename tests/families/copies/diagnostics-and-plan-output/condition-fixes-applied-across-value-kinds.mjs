// The conditions: each kind's petal tested through each read path, the fixed and variable-index read inside the
// condition, the others through petalValue; [the petal, its test with `%` for the read]
const KINDS = {
  integer: ["19", "% > 0"],
  number: ["1.75", "% > 0"],
  text: ['"Orchid"', '% != ""'],
  list: ["[19]", "%.length > 0"],
  set: ["set[19]", "%.length > 0"],
  dict: ["dict{petal: 19}", "%.length > 0"],
};
const READS = {
  fixed: "grove[0].petal",
  "variable-index": "grove[pos].petal",
  computed: "grove[pos + 0].petal",
  "call-path": "bloom().petal",
  "nested-random": "grove.random().petal",
  parenthesized: "(grove[0]).petal",
};
const condition = (petal, test, read) => {
  const inline = read === "fixed" || read === "variable-index";
  const lines = [
    "let value = 404",
    `let grove = [{petal: ${petal}}]`,
    "let pos = 0",
    "function bloom { return grove[0] }",
  ];
  if (!inline) lines.push(`let petalValue = ${READS[read]}`);
  lines.push(
    `if ${test.replace("%", inline ? READS[read] : "petalValue")} { say "open" }`,
    "exit\n",
  );
  return lines.join("\n");
};

// captured applied inputs.
const applied = [
  ...[
    ["fixed", "computed", "call-path"],
    ["variable-index", "nested-random", "parenthesized"],
  ].flatMap((reads) =>
    Object.entries(KINDS).flatMap(([kind, [petal, test]]) =>
      reads.map((read) => [`condition/${kind}/${read}`, condition(petal, test, read)]),
    ),
  ),
  ["plain-property", 'let badge = {tags: ["orchid"], count: 19}\nsay "${badge.count}"\nexit\n'],
  [
    "speaker-method-fix",
    'speaker guide { title: "Orchid" }\nlet packet = {guide: guide}\nsay packet.guide.title\nexit\n',
  ],
  ["union-variable", 'let blossom: integer | string = 19\nblossom = "Iris"\nsay blossom\nexit\n'],
  [
    "union-list",
    'let blossoms: list[integer | string] = [19]\nblossoms.add("Iris")\nsay blossoms.last\nexit\n',
  ],
  [
    "union-dict",
    'let blossoms: dict[string, integer | string] = dict{a: 19}\nblossoms["b"] = "Iris"\nsay blossoms["b"]\nexit\n',
  ],
  ["join-operand", 'let petal = 19\nsay "Petals: ${petal + 3}"\nexit\n'],
  [
    "mixed-store",
    'let audience: speaker | object = player\nif [true, false].random() { audience = {title: "Other"}\nsay "object" } else { say "speaker" }\naudience.orchid = 19\nsay "done"\nexit\n',
  ],
  [
    "mixed-method",
    'let audience: speaker | object = player\nif [true, false].random() { audience = {title: "Other"}\nsay "object" } else { say "speaker" }\naudience.clear()\nexit\n',
  ],
  [
    "pure-method",
    'speaker guide { title: "Orchid" }\nlet packet = {guide: guide}\npacket.guide.clear()\nexit\n',
  ],
  [
    "property-store",
    'speaker guide { title: "Orchid" }\nlet packet = {guide: guide}\npacket.guide.orchid = 19\nsay packet.guide.orchid\nexit\n',
  ],
];

// the run analysed the four store and method programs with hostValue; the conditions it only compiled, without globals
const analysed = new Set(["mixed-store", "mixed-method", "pure-method", "property-store"]);
export const cases = applied.map(([name, source]) =>
  analysed.has(name) ? [name, source, ["hostValue"]] : [name, source],
);
export const globals = [];
export const checks = ["publication"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node applied.mjs <root>", "R/astra-m4-s8d-review-r4.md:75"]],
  sources: 46,
  sha256: "1edea3cbcda65d7832acc4c351b091d4d0b562c876a93da71bb54390dc1a6f02",
};
