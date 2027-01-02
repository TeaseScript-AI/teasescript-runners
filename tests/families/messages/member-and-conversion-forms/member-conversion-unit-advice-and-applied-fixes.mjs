// #1240: its own member, conversion and unit-return cases and the repairs it pasted from their offered forms, both
// input revisions. Four use the parameterless `()` function form `main` no longer parses (TSP026) in cases about the
// advice, not the parse: dropped.
const OWN_FIELDS = ["first", "last", "random"].flatMap((k) => [
  [`nested-${k}`, `let box = {entry: {${k}: 1}}\nbox.entry.${k} = 2\nsay box.entry.${k}\nexit\n`],
  [`copy-${k}`, `let a = {${k}: 1}\nlet b = a\nb.${k} = 2\nsay b.${k}\nexit\n`],
  [`if-${k}`, `let a = {${k}: 1, ok: true}\nif a.ok { a.${k} = 2 }\nsay a.${k}\nexit\n`],
  [`wrong-${k}`, `let a = {entry: {${k}: 1}}\na.entry.${k} = "bad"\nexit\n`],
]);
// each receiver at three uses
const RECEIVERS = [
  ["object", "let a = {n: 1}"],
  ["dict", "let a = dict{n: 1}"],
  ["text", 'let a = "hello"'],
  ["list", "let a = [1]"],
  ["unknown", 'let a = load("astra", default: null)'],
  ["nullable", "function keep(x) { return x }\nlet a: list[integer]? = keep([1])"],
].flatMap(([receiver, first]) =>
  ["a[true]", 'a.get("n", default: 0)', 'a.takeLast("x")'].map((use) => [
    `${receiver}-say ${use}`,
    `${first}\nsay ${use}\nexit\n`,
  ]),
);
export const cases = [
  ...OWN_FIELDS,
  [
    "nested-own",
    "let a = {first: {last: {random: 1}}}\na.first.last.random = 2\nsay a.first.last.random\nexit\n",
  ],
  [
    "nullable",
    "function keep(x) { return x }\nlet a: object? = keep({first: 1})\nif a != null { a.first = 2 }\nexit\n",
  ],
  ["nullable-null", "let a: object? = null\na.first = 2\nexit\n"],
  ["list-invalid", "let a = [1, 2]\na.last = 2\nexit\n"],
  ["dict-invalid", "let a = dict{random: 1}\na.random = 2\nexit\n"],
  ["absent", "let a = {value: 1}\na.first = 2\nexit\n"],
  ...RECEIVERS,
  [
    "union-object-list",
    'function keep(x) { return x }\nlet a: object | list[integer] = keep([1])\nsay a["bad"]\nexit\n',
  ],
  [
    "union-list-dict",
    "function keep(x) { return x }\nlet a: list[integer] | dict[string, integer] = keep([1])\nsay a[true]\nexit\n",
  ],
  [
    "union-text-object",
    'function keep(x) { return x }\nlet a: string | object = keep("hi")\nsay a[false]\nexit\n',
  ],
  ["duration-sum", "let n = 2\nlet delay: duration = n + 1\nsay delay\nexit\n"],
  ["angle-negative", "let tilt: angle = -45\nsay tilt\nexit\n"],
  ["duration-element", "let ds: list[duration] = [1 s]\nds.add(3)\nsay ds[0]\nexit\n"],
  ["date", 'let day: date = "2026-10-28"\nsay day\nexit\n'],
  ["time", 'let t: time = "12:34:00"\nsay t\nexit\n'],
  ["datetime", 'let t: datetime = "2026-10-28T12:34:00"\nsay t\nexit\n'],
  ["text-property", 'let n = 5\nlet a = {label: "x"}\na.label = n\nsay a.label\nexit\n'],
  ["angle-read", "let a = 90 deg\nsay a.radians\nexit\n"],
  ["angle-unstable", "let a = [90 deg]\nsay a.random().degrees\nexit\n"],
  ["dict-add", "let d = dict{a: 1}\nd.add(2)\nexit\n"],
  ["dict-store", "let d = dict{a: 1}\nd.b = 2\nexit\n"],
  ["dict-read", "let d = dict{a: 1}\nsay d.a\nexit\n"],
  ["object-read", 'let a = {title: "hall"}\nsay a["title"]\nexit\n'],
  ["text-size", 'let t = " hello "\nsay t.size\nexit\n'],
  ["text-uppercase", 'let t = " hello "\nsay t.toUpperCase()\nexit\n'],
  ["text-substring", 'let t = " hello "\nsay t.substring\nexit\n'],
  ["text-includes", 'let t = " hello "\nsay t.includes("e")\nexit\n'],
  ["text-trim", 'let t = " hello "\nsay t.trim\nexit\n'],
  ["text-length", 'let t = "hello"\nsay t.length()\nexit\n'],
  ["list-join", 'let xs = ["a", "b"]\nsay xs.join\nexit\n'],
  ["list-element", "let xs = [1]\nsay xs + 2\nexit\n"],
  ["list-reverse", "let xs = [1]\nsay 2 + xs\nexit\n"],
  ["list-range", "let xs = [1]\nsay xs + (2..4)\nexit\n"],
  ["range-reverse", "let xs = [1]\nsay (2..4) + xs\nexit\n"],
  ["set-list", "let xs = [1]\nlet s = set[2]\nsay xs + s\nexit\n"],
  ["unit-argument", "function f(d: duration) { say d }\nf(3)\nexit\n"],
  ["text-literal", 'let box = {label: "x"}\nbox.label = 5\nexit\n'],
  ["angle-store", "let a = 90 deg\na.degrees = 2\nexit\n"],
  ["list-store", "let xs = [1]\nxs.join = 2\nexit\n"],
  ["union-fix", "function hide(x) { return x }\nlet d: duration = hide(3)\nexit\n"],
  ["duration-sum:fixed", "let n = 2\nlet delay: duration = (n + 1) s\nsay delay\nexit\n"],
  ["angle-negative:fixed", "let tilt: angle = (-45) deg\nsay tilt\nexit\n"],
  ["duration-element:fixed", "let ds: list[duration] = [1 s]\nds.add(3 s)\nsay ds[0]\nexit\n"],
  ["date:fixed", "let day: date = toDate(...)\nsay day\nexit\n"],
  ["time:fixed", "let t: time = toTime(...)\nsay t\nexit\n"],
  ["datetime:fixed", "let t: datetime = toDateTime(...)\nsay t\nexit\n"],
  ["text-property:fixed", 'let n = 5\nlet a = {label: "x"}\na.label = "${n}"\nsay a.label\nexit\n'],
  ["angle-read:fixed", "let a = 90 deg\nsay toRad(a)\nexit\n"],
  ["angle-unstable:fixed", "let a = [90 deg]\nsay toDeg(...)\nexit\n"],
  ["dict-add:fixed", "let d = dict{a: 1}\nd[key] = value\nexit\n"],
  ["dict-store:fixed", 'let d = dict{a: 1}\nd["b"] = value = 2\nexit\n'],
  ["dict-read:fixed", 'let d = dict{a: 1}\nsay d["a"]\nexit\n'],
  ["object-read:fixed", 'let a = {title: "hall"}\nsay a.title\nexit\n'],
  ["text-size:fixed", 'let t = " hello "\nsay t.length\nexit\n'],
  ["text-uppercase:fixed", 'let t = " hello "\nsay t.uppercase()\nexit\n'],
  ["text-substring:fixed", 'let t = " hello "\nsay t.substring(...)\nexit\n'],
  ["text-includes:fixed", 'let t = " hello "\nsay t.contains(...)\nexit\n'],
  ["text-trim:fixed", 'let t = " hello "\nsay t.trim()\nexit\n'],
  ["text-length:fixed", 'let t = "hello"\nsay t.length\nexit\n'],
  ["list-join:fixed", 'let xs = ["a", "b"]\nsay xs.join()\nexit\n'],
  ["list-element:fixed", "let xs = [1]\nsay xs + [2]\nexit\n"],
  ["list-add-expression:fixed", "let xs = [1]\nsay xs.add(2)\nexit\n"],
  ["list-reverse:fixed", "let xs = [1]\nsay [2] + xs\nexit\n"],
  ["list-range:fixed", "let xs = [1]\nsay xs + (2..4).toList()\nexit\n"],
  ["range-reverse:fixed", "let xs = [1]\nsay (2..4).toList() + xs\nexit\n"],
  [
    "fn-first",
    "let a = {first: 1}\nfunction change { a.first = 2 }\nchange()\nsay a.first\nexit\n",
  ],
  ["fn-last", "let a = {last: 1}\nfunction change { a.last = 2 }\nchange()\nsay a.last\nexit\n"],
  [
    "fn-random",
    "let a = {random: 1}\nfunction change { a.random = 2 }\nchange()\nsay a.random\nexit\n",
  ],
  ["unit-return", "function f: duration { return 3 }\nsay f()\nexit\n"],
  ["typed-list-add", "let xs = [1]\nlet ys: list[integer] = xs + 2\nsay ys\nexit\n"],
  ["list-plus-unstable", "let xs = [[1]]\nsay xs.random() + 2\nexit\n"],
  ["nested-wrong", 'let a = {first: {last: {random: 1}}}\na.first.last.random = "bad"\nexit\n'],
  ["mixed-parameter-index", "function at(a) { say a[true] }\nat([1])\nat(dict{n: 1})\nexit\n"],
  ["mixed-parameter-method", 'function at(a) { say a.takeLast("x") }\nat([1])\nat({n: 1})\nexit\n'],
  [
    "nullable-parameter",
    "function setit(a: object?) { if a != null { a.first = 2 } }\nsetit({first: 1})\nsetit(null)\nexit\n",
  ],
  ["set-method", 'let s = set[1]\nsay s.take("x")\nexit\n'],
  ["dict-default-keys", "let d = dict{a: 1}\nsay d.keys()\nexit\n"],
  ["object-index-store", 'let a = {n: 1}\na["n"] = 2\nexit\n'],
  ["date-element", 'let ds: list[date] = [toDate("2026-10-28")]\nds.add("2026-10-29")\nexit\n'],
  ["text-element", 'let xs: list[string] = ["hi"]\nxs.add(1)\nexit\n'],
  ["typed-list-add:fixed", "let xs = [1]\nlet ys: list[integer] = xs.add(2)\nsay ys\nexit\n"],
  ["dict-store-whole:fixed", 'let d = dict{a: 1}\nd["b"] = value\nexit\n'],
  ["list-plus-unstable:fixed", "let xs = [[1]]\nsay add(...)\nexit\n"],
];

// the globals the recorded run passed
export const globals = [];

// #1240's witnesses that an offered repair with a placeholder (`(...)`, `key`, `value`) does not compile once pasted
const placeholder = "the offered repair's placeholder pasted";
export const meantUnparsed = Object.fromEntries(
  [
    "date:fixed",
    "time:fixed",
    "datetime:fixed",
    "angle-unstable:fixed",
    "dict-add:fixed",
    "dict-store:fixed",
    "text-substring:fixed",
    "text-includes:fixed",
    "dict-store-whole:fixed",
    "list-plus-unstable:fixed",
  ].map((name) => [name, placeholder]),
);

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'SX_HEAVY_MEM=2G SX_HEAVY_SWAP=0 sx-queue add --name astra-i1240-$family --dir "$ROOT" -- timeout 180m bash job.sh node own.mjs "$ROOT/wt" "$family"',
      "R/astra-m4-i1240-review/submit.sh:4, R/astra-m4-i1240-review/submit.sh:5",
    ],
    ["node own.mjs <tree> followup", "R/astra-m4-i1240-review/initial-results/repairs.jsonl:1"],
    [
      "node own.mjs <tree> followup",
      "R/astra-m4-i1240-review/queue-logs/1-20261028130208029952090-astra-i1240-followup.log:2",
    ],
  ],
  sources: 116,
  sha256: "b441a56ceeee1d06d597942c292267505ca92306d97f757d15689471bd361e9c",
  dropped: [
    [
      "eb7c5b0eb1acdf133811553430190bd15c828f4aac78ea8c390b51af219210b3",
      "the parameterless `()` function form, which `main` no longer parses (TSP026), in a case about the advice",
    ],
    [
      "465af069111c8d699c1e091952a93162adccc533c3e906c0e2f4224a0b908e31",
      "the parameterless `()` function form, which `main` no longer parses (TSP026), in a case about the advice",
    ],
    [
      "d1727000c121daa3b7b012ea417672bf5b43e0c70c53670d81627b42cd2f3e6d",
      "the parameterless `()` function form, which `main` no longer parses (TSP026), in a case about the advice",
    ],
    [
      "85bbc22a4037a375a52de4d8fbec0a447acb3bf7751a52ab589b2604608b568e",
      "the parameterless `()` function form, which `main` no longer parses (TSP026), in a case about the advice",
    ],
  ],
};
