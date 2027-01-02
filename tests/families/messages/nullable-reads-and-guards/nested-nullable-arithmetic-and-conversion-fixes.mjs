// captured inputs; #1241.
const repeated = (n, line) => Array.from({ length: n }, (_, i) => line(i));
// original-40 to -49: the depth boundaries (256 and 257 nested guards, 1025 and 1026 `.next` reads) and the widths 64
// and 128 (duration declarations from a nullable and a plain operand, missing-property sums)
const BOUNDARIES = [
  ...[256, 257].map((depth) => [
    "let outer: duration = 2",
    ...repeated(depth, () => "if hostValue == 1 {"),
    "let inner: duration = 2",
    'say "${hostValue}"',
    ...repeated(depth, () => "}"),
  ]),
  ...[1025, 1026].map((depth) => ["let v = hostValue", `say v${".next".repeat(depth)}`]),
  ...["[2, null].random()", "2"].flatMap((n) =>
    [64, 128].map((width) => [
      `let n = ${n}`,
      ...repeated(width, (i) => `let d${i}: duration = 2 * (3 + (n * 4))\nsay d${i}`),
    ]),
  ),
  ...[64, 128].map((width) => [
    "let n = 2",
    ...repeated(width, (i) => `say ({n: ${i}}).missing + [1]`),
  ]),
].map((lines, i) => [`original-${40 + i}`, [...lines, "exit"].join("\n")]);
const review = [
  [
    "original-1",
    "let ns = [2, null]\nlet n = ns[1]\nlet converted: duration = 2 * (3 + (n * 4))\nsay converted\nexit\n",
  ],
  [
    "original-2",
    "let ns = [2, null]\nlet n = ns[1]\nlet converted: duration = -(2 + -n)\nsay converted\nexit\n",
  ],
  [
    "original-3",
    "let ns = [2, null]\nlet n = ns[1]\nlet converted: duration = ({outer: {v: 2 * (n + 1)}}).outer.v\nsay converted\nexit\n",
  ],
  [
    "original-4",
    'let ns = [2, null]\nlet n = ns[1]\nlet converted: duration = "${2 * (n + 1)}".length\nsay converted\nexit\n',
  ],
  [
    "original-5",
    "let ns = [2, null]\nlet n = ns[1]\nlet converted: duration = [1 .. (n + 1)].length\nsay converted\nexit\n",
  ],
  [
    "original-6",
    'let ns = [2, null]\nlet n = ns[1]\nlet converted: duration = "${n is integer}".length\nsay converted\nexit\n',
  ],
  [
    "original-7",
    'let ns = [2, null]\nlet n = ns[1]\nlet converted: duration = dict{["${n + 1}"]: 3}.keys.length\nsay converted\nexit\n',
  ],
  [
    "original-8",
    'let ns = [2, null]\nlet n = ns[1]\nlet converted: duration = toInteger("${n + 1}", default: 1)\nsay converted\nexit\n',
  ],
  ["original-9", "let n = 2\nlet converted: duration = 2 * (3 + (n * 4))\nsay converted\nexit\n"],
  ["original-10", "let n = 2\nlet converted: duration = -(2 + -n)\nsay converted\nexit\n"],
  [
    "original-11",
    "let n = 2\nlet converted: duration = ({outer: {v: 2 * (n + 1)}}).outer.v\nsay converted\nexit\n",
  ],
  [
    "original-12",
    'let n = 2\nlet converted: duration = "${2 * (n + 1)}".length\nsay converted\nexit\n',
  ],
  [
    "original-13",
    "let n = 2\nlet converted: duration = [1 .. (n + 1)].length\nsay converted\nexit\n",
  ],
  [
    "original-14",
    'let n = 2\nlet converted: duration = "${n is integer}".length\nsay converted\nexit\n',
  ],
  [
    "original-15",
    'let n = 2\nlet converted: duration = dict{["${n + 1}"]: 3}.keys.length\nsay converted\nexit\n',
  ],
  [
    "original-16",
    'let n = 2\nlet converted: duration = toInteger("${n + 1}", default: 1)\nsay converted\nexit\n',
  ],
  ["original-17", "let ns = [2, null]\nlet n = ns[1]\nsay 2 * (3 + (n * 4))\nexit\n"],
  ["original-18", "let ns = [2, null]\nlet n = ns[1]\nsay -(2 + -n)\nexit\n"],
  [
    "original-19",
    "let ns = [2, null]\nlet n = ns[1]\nsay ({outer: {v: 2 * (n + 1)}}).outer.v\nexit\n",
  ],
  ["original-20", 'let ns = [2, null]\nlet n = ns[1]\nsay "${2 * (n + 1)}"\nexit\n'],
  ["original-21", "let ns = [2, null]\nlet n = ns[1]\nfor i in 1 .. (n + 1) { say i }\nexit\n"],
  ["original-22", "let ns = [2, null]\nlet n = ns[1]\nsay (n + 1) is integer\nexit\n"],
  [
    "original-23",
    'let ns = [2, null]\nlet n = ns[1]\nlet d = dict{["${n + 1}"]: 3}\nsay d.keys\nexit\n',
  ],
  [
    "original-24",
    "let ns = [2, null]\nlet n = ns[1]\nfunction f(x: integer) { say x }\nf(2 * (n + 1))\nexit\n",
  ],
  [
    "original-25",
    'let ns = [2, null]\nlet n = ns[1]\nsay toInteger("${n + 1}", default: 1)\nexit\n',
  ],
  [
    "original-26",
    "function f: duration { return 2 * (3 + ([2, null].random() * 4)) }\nsay f()\nexit\n",
  ],
  ["original-27", "let n = [2, null].random()\nlet d = 1 s\nd = 2 * (n + 1)\nsay d\nexit\n"],
  ["original-28", "let x: integer | number = 3\nsay x\nexit\n"],
  ["original-29", 'let xs = [1]\nsay xs + "x"\nexit\n'],
  ["original-30", 'let xs: set[integer] = set["wrong"]\nexit\n'],
  ["original-31", 'let v = dict{a: 1}.get(hostOther, default: "wrong")\nsay v\nexit\n'],
  ["original-32", 'let rows: list[integer] = ["one", "two"]\nexit\n'],
  [
    "original-33",
    'let entries: dict[string, list[integer]] = dict{a: [hostValue, "wrong"]}\nsay entries\nexit\n',
  ],
  [
    "original-34",
    'let input = {n: 4, words: "ok"}\nlet copy = input\ncopy = hostValue\nrepeat copy.n {}\nsay copy.words\nexit\n',
  ],
  [
    "original-35",
    "let box = {inner: {n: 3}}\nbox = hostValue\nsay box.inner.n\nrepeat box.inner.n {}\nexit\n",
  ],
  ["original-36", "let n = [2, null].random()\nlet d: duration = 2 * (3 + (n * 4))\nsay d\nexit"],
  ["original-37", 'let x = "hi"\nsay x.size\nlet d: duration = 3\nsay [1].join\nexit'],
  ["original-38", 'let xs = [1]\nsay xs + "x"\nexit'],
  [
    "original-39",
    'let n = [2, null].random()\nlet d: duration = dict{["${n + 1}"]: 3}.keys.length\nsay d\nexit',
  ],
  ...BOUNDARIES,
  [
    "archived paste/(n otherwise 0)",
    'let ns = [2, null]\nlet n = ns[1]\nsay toInteger("${(n otherwise 0) + 1}", default: 1)\nexit\n',
  ],
  [
    "archived paste/(n otherwise 0)",
    "let ns = [2, null]\nlet n = ns[1]\nsay 2 * (3 + ((n otherwise 0) * 4))\nexit\n",
  ],
  [
    "archived paste/(-(2 + -n)) s",
    "let n = 2\nlet converted: duration = (-(2 + -n)) s\nsay converted\nexit\n",
  ],
  [
    "archived paste/({outer: {v: 2 * (n + 1)}}).outer.v s",
    "let n = 2\nlet converted: duration = ({outer: {v: 2 * (n + 1)}}).outer.v s\nsay converted\nexit\n",
  ],
  [
    "archived paste/(n otherwise 0)",
    "let ns = [2, null]\nlet n = ns[1]\nsay ({outer: {v: 2 * ((n otherwise 0) + 1)}}).outer.v\nexit\n",
  ],
  [
    "archived paste/(n otherwise 0)",
    "let ns = [2, null]\nlet n = ns[1]\nfunction f(x: integer) { say x }\nf(2 * ((n otherwise 0) + 1))\nexit\n",
  ],
  [
    "archived paste/(n otherwise 0)",
    "let ns = [2, null]\nlet n = ns[1]\nfor i in 1 .. ((n otherwise 0) + 1) { say i }\nexit\n",
  ],
  [
    'archived paste/dict{["${n + 1}"]: 3}.keys.length s',
    'let n = 2\nlet converted: duration = dict{["${n + 1}"]: 3}.keys.length s\nsay converted\nexit\n',
  ],
  [
    "archived paste/(n otherwise 0)",
    "let ns = [2, null]\nlet n = ns[1]\nsay ((n otherwise 0) + 1) is integer\nexit\n",
  ],
  [
    "archived paste/(2 * (3 + (n * 4))) s",
    "let n = 2\nlet converted: duration = (2 * (3 + (n * 4))) s\nsay converted\nexit\n",
  ],
  [
    "archived paste/(n otherwise 0)",
    "let ns = [2, null]\nlet n = ns[1]\nsay -(2 + -(n otherwise 0))\nexit\n",
  ],
  [
    "archived paste/(n otherwise 0)",
    'let ns = [2, null]\nlet n = ns[1]\nsay "${2 * ((n otherwise 0) + 1)}"\nexit\n',
  ],
  [
    "archived paste/(n otherwise 0)",
    'let ns = [2, null]\nlet n = ns[1]\nlet d = dict{["${(n otherwise 0) + 1}"]: 3}\nsay d.keys\nexit\n',
  ],
  [
    "archived paste/[1 .. (n + 1)].length s",
    "let n = 2\nlet converted: duration = [1 .. (n + 1)].length s\nsay converted\nexit\n",
  ],
  [
    'archived paste/"${2 * (n + 1)}".length s',
    'let n = 2\nlet converted: duration = "${2 * (n + 1)}".length s\nsay converted\nexit\n',
  ],
  [
    'archived paste/"${n is integer}".length s',
    'let n = 2\nlet converted: duration = "${n is integer}".length s\nsay converted\nexit\n',
  ],
  ["spot.json/text size at say", 'let t = "hello"\nsay t.size\nexit\n'],
  ["spot.json/paste/t.length", 'let t = "hello"\nsay t.length\nexit\n'],
  [
    'spot.json/d["absent"] + element at receiver',
    'let d = dict{found: [1]}\nsay (d["absent"] + 2).length\nexit\n',
  ],
  [
    "spot.json/null element's items + element at nested product",
    'let boxes = [{n: 2, text: "hello", items: [1]}, null]\nsay 2 * (3 * (boxes[1].items + 2))\nexit\n',
  ],
  ["spot.json/dict of integer at logic", "let d = dict{k: 1}\nsay d.k and true\nexit\n"],
  [
    "spot.json/nested join of object at untyped returned argument",
    "let box = {items: [{n: 1}]}\nfunction id(p) {\n  return p\n}\nlet w: string = id(box.items.join)\nsay w\nexit\n",
  ],
  [
    "spot.json/list of text + number at text store",
    'let xs = ["a"]\nlet v = "x"\nv = xs + 1.5\nexit\n',
  ],
  [
    "spot.json/object + list of integer at untyped trim argument",
    'let xs = [1]\nfunction use(p) {\n  say p.trim()\n}\nuse({n: "x"} + xs)\nexit\n',
  ],
  [
    "spot.json/integer + list of boolean at string declaration",
    "let xs = [true]\nlet v: string = 1 + xs\nexit\n",
  ],
  ["spot.json/list of duration + object at wait", 'let xs = [1 s]\nwait xs + {n: "x"}\nexit\n'],
  [
    "spot.json/text + list of list at interpolated sum",
    'let xs = [[1]]\nsay "${("a" + xs) + 1}"\nexit\n',
  ],
  [
    "spot.json/number + list of set at integer argument",
    "let xs = [set[1]]\nfunction count(p: integer) {\n  say p\n}\ncount(1.5 + xs)\nexit\n",
  ],
  [
    "spot.json/ns[5] into string argument",
    'let n = 2\nlet s = "2026-10-28"\nlet d = dict{found: 2}\nlet ns = [2]\nlet boxes = [{n: 2}, null]\nlet maybe = boxes[1]\nlet held = dict{a: {n: 2}, b: null}.values.random()\nlet outer = {inner: boxes[1]}\nlet fine = {n: 2}\nlet maybeN = [2, null].random()\nfunction use(p: string) {\n  say p\n}\nuse(ns[5])\nexit\n',
  ],
  [
    "spot.json/maybeN + 1 into duration declaration",
    'let n = 2\nlet s = "2026-10-28"\nlet d = dict{found: 2}\nlet ns = [2]\nlet boxes = [{n: 2}, null]\nlet maybe = boxes[1]\nlet held = dict{a: {n: 2}, b: null}.values.random()\nlet outer = {inner: boxes[1]}\nlet fine = {n: 2}\nlet maybeN = [2, null].random()\nlet p: duration = maybeN + 1\nexit\n',
  ],
  [
    "spot.json/-maybeN into duration declaration",
    'let n = 2\nlet s = "2026-10-28"\nlet d = dict{found: 2}\nlet ns = [2]\nlet boxes = [{n: 2}, null]\nlet maybe = boxes[1]\nlet held = dict{a: {n: 2}, b: null}.values.random()\nlet outer = {inner: boxes[1]}\nlet fine = {n: 2}\nlet maybeN = [2, null].random()\nlet p: duration = -maybeN\nexit\n',
  ],
  [
    "spot.json/2 * (maybeN * 3) into duration declaration",
    'let n = 2\nlet s = "2026-10-28"\nlet d = dict{found: 2}\nlet ns = [2]\nlet boxes = [{n: 2}, null]\nlet maybe = boxes[1]\nlet held = dict{a: {n: 2}, b: null}.values.random()\nlet outer = {inner: boxes[1]}\nlet fine = {n: 2}\nlet maybeN = [2, null].random()\nlet p: duration = 2 * (maybeN * 3)\nexit\n',
  ],
  [
    "spot.json/({v: maybeN + 1}).v into duration declaration",
    'let n = 2\nlet s = "2026-10-28"\nlet d = dict{found: 2}\nlet ns = [2]\nlet boxes = [{n: 2}, null]\nlet maybe = boxes[1]\nlet held = dict{a: {n: 2}, b: null}.values.random()\nlet outer = {inner: boxes[1]}\nlet fine = {n: 2}\nlet maybeN = [2, null].random()\nlet p: duration = ({v: maybeN + 1}).v\nexit\n',
  ],
  [
    'spot.json/"${maybeN}".length into duration declaration',
    'let n = 2\nlet s = "2026-10-28"\nlet d = dict{found: 2}\nlet ns = [2]\nlet boxes = [{n: 2}, null]\nlet maybe = boxes[1]\nlet held = dict{a: {n: 2}, b: null}.values.random()\nlet outer = {inner: boxes[1]}\nlet fine = {n: 2}\nlet maybeN = [2, null].random()\nlet p: duration = "${maybeN}".length\nexit\n',
  ],
  [
    "spot.json/2 * (n * 3) into duration declaration",
    'let n = 2\nlet s = "2026-10-28"\nlet d = dict{found: 2}\nlet ns = [2]\nlet boxes = [{n: 2}, null]\nlet maybe = boxes[1]\nlet held = dict{a: {n: 2}, b: null}.values.random()\nlet outer = {inner: boxes[1]}\nlet fine = {n: 2}\nlet maybeN = [2, null].random()\nlet p: duration = 2 * (n * 3)\nexit\n',
  ],
  [
    "spot.json/paste/(2 * (n * 3)) s",
    'let n = 2\nlet s = "2026-10-28"\nlet d = dict{found: 2}\nlet ns = [2]\nlet boxes = [{n: 2}, null]\nlet maybe = boxes[1]\nlet held = dict{a: {n: 2}, b: null}.values.random()\nlet outer = {inner: boxes[1]}\nlet fine = {n: 2}\nlet maybeN = [2, null].random()\nlet p: duration = (2 * (n * 3)) s\nexit\n',
  ],
  [
    "spot.json/({v: n + 1}).v into duration declaration",
    'let n = 2\nlet s = "2026-10-28"\nlet d = dict{found: 2}\nlet ns = [2]\nlet boxes = [{n: 2}, null]\nlet maybe = boxes[1]\nlet held = dict{a: {n: 2}, b: null}.values.random()\nlet outer = {inner: boxes[1]}\nlet fine = {n: 2}\nlet maybeN = [2, null].random()\nlet p: duration = ({v: n + 1}).v\nexit\n',
  ],
  [
    "spot.json/paste/({v: n + 1}).v s",
    'let n = 2\nlet s = "2026-10-28"\nlet d = dict{found: 2}\nlet ns = [2]\nlet boxes = [{n: 2}, null]\nlet maybe = boxes[1]\nlet held = dict{a: {n: 2}, b: null}.values.random()\nlet outer = {inner: boxes[1]}\nlet fine = {n: 2}\nlet maybeN = [2, null].random()\nlet p: duration = ({v: n + 1}).v s\nexit\n',
  ],
  [
    'spot.json/"${n}".length into duration declaration',
    'let n = 2\nlet s = "2026-10-28"\nlet d = dict{found: 2}\nlet ns = [2]\nlet boxes = [{n: 2}, null]\nlet maybe = boxes[1]\nlet held = dict{a: {n: 2}, b: null}.values.random()\nlet outer = {inner: boxes[1]}\nlet fine = {n: 2}\nlet maybeN = [2, null].random()\nlet p: duration = "${n}".length\nexit\n',
  ],
  [
    'spot.json/paste/"${n}".length s',
    'let n = 2\nlet s = "2026-10-28"\nlet d = dict{found: 2}\nlet ns = [2]\nlet boxes = [{n: 2}, null]\nlet maybe = boxes[1]\nlet held = dict{a: {n: 2}, b: null}.values.random()\nlet outer = {inner: boxes[1]}\nlet fine = {n: 2}\nlet maybeN = [2, null].random()\nlet p: duration = "${n}".length s\nexit\n',
  ],
];

// its own programs were analysed with hostValue and hostOther, and its archived pastes and spot cases with hostValue
// alone
const generated = review.map(([name, source]) =>
  name.startsWith("archived paste/") || name.startsWith("spot.json/")
    ? [name, source, ["hostValue"]]
    : [name, source],
);
export const globals = ["hostValue", "hostOther"];
export const checks = ["publication"];

// review.mjs cases analysed its first 29 programs again, under its own names, passing `hostValue` alone (the capture's
// job 2)
const captured = [
  ...[
    ["null", 8],
    ["present", 8],
    ["warning", 9],
  ].flatMap(([kind, n]) => Array.from({ length: n }, (_, i) => `${kind}-${i}`)),
  "typed-result",
  "compound-null",
  "written-type",
  "same-site-list-plus",
].map((family, i) => [`${family}/source`, review[i][1], ["hostValue"]]);
export const cases = [...generated, ...captured];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["review.mjs provenance", "R/astra-m4-i1241-review-r4/COMMANDS:6"],
    ["review.mjs spot", "R/astra-m4-i1241-review-r4/COMMANDS:7"],
    ["review.mjs cases", "R/astra-m4-i1241-review-r4/COMMANDS:8"],
    ["review.mjs stops", "R/astra-m4-i1241-review-r4/COMMANDS:9"],
    ["review.mjs growth", "R/astra-m4-i1241-review-r4/COMMANDS:10"],
  ],
  sources: 118,
  sha256: "89ab6e0e32613e5d3c692d8b60ef913f7432ceffb62f07a3a46e71a25f1de41e",
};
