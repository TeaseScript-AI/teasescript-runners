// #1272: its cases, the growth task's selection chain and the paste task's pasted forms.
// each selection key stored through, in carriers one level deep (`matrix-`) and deeper (`deep-`), with a wrong and a
// host value; then stored as the final field and through a list's selection
const stored = (declaration, path, value, read = path) =>
  `${declaration}\nsay "BEFORE"\n${path} = ${value}\nsay ${read}\nsay "AFTER"\nexit\n`;
const SELECTION_STORES = ["first", "last", "random"].flatMap((k) => [
  ...[
    ["matrix", "direct", `let box = {${k}:{n:1}}`, `box.${k}.n`],
    ["matrix", "copied", `let seed = {${k}:{n:1}}\nlet box = seed`, `box.${k}.n`],
    ["matrix", "projected", `let wrapper = {box:{${k}:{n:1}}}`, `wrapper.box.${k}.n`],
    ["matrix", "indexed", `let boxes = [{${k}:{n:1}}]`, `boxes[0].${k}.n`],
    ["deep", "three", `let box = {${k}:{${k}:{${k}:{n:1}}}}`, `box.${k}.${k}.${k}.n`],
    [
      "deep",
      "alternate",
      `let box = {${k}:{ordinary:{last:{random:{n:1}}}}}`,
      `box.${k}.ordinary.last.random.n`,
    ],
    ["deep", "list", `let box = {${k}:[{first:{n:1}}]}`, `box.${k}.first.first.n`],
    ["deep", "indexed", `let boxes = [{${k}:{last:{n:1}}}]`, `boxes[0].${k}.last.n`],
    ["deep", "copied", `let seed = {${k}:{last:{n:1}}}\nlet box = seed`, `box.${k}.last.n`],
    [
      "deep",
      "projected-copy",
      `let seed = {container:{${k}:{last:{n:1}}}}\nlet box = seed.container`,
      `box.${k}.last.n`,
    ],
  ].flatMap(([depth, carrier, declaration, path]) =>
    ['"bad"', "hostValue"].map((value) => [
      `${depth}-${k}-${carrier}-${value}`,
      stored(declaration, path, value),
    ]),
  ),
  [`final-${k}`, stored(`let box = {${k}:1}`, `box.${k}`, "hostValue")],
  [
    `list-${k}`,
    stored(
      "let boxes = [{n:1}]",
      `boxes.${k === "random" ? "random()" : k}.n`,
      "hostValue",
      "boxes[0].n",
    ),
  ],
]);
const reviewed = [
  [
    "diff-landing-union",
    'let left = [3]\nlet result: list[integer | string] = left + ["a"]\nsay result.length\nexit\n',
  ],
  [
    "diff-call-parameters",
    'function merge(a, b) { return a + b }\nlet result = merge([3], ["a"])\nsay result.length\nexit\n',
  ],
  ["diff-known-with-host", 'let result = [3, hostValue] + ["a"] + [4]\nsay result.length\nexit\n'],
  ["diff-right-site", 'let result = [3] + (["a"] + [4])\nsay result[0] + 2\nexit\n'],
  [
    "diff-right-name",
    'let tail = [3]\nlet result = [4] + (tail + ["a"])\nsay result.length\nexit\n',
  ],
  [
    "diff-right-written",
    'let tail: list[integer | string] = [3]\nlet result = [4] + (tail + ["a"])\nsay result.length\nexit\n',
  ],
  [
    "diff-later-null",
    'let left = [3]\nlet result = left + ["a"] + [null]\nsay result.length\nexit\n',
  ],
  [
    "diff-external-number",
    'let left = [3, hostValue / 2]\nlet result = left + ["a"]\nsay result.length\nexit\n',
  ],
  ["diff-nested-fix", 'let left = [[3]]\nlet result = left + [["a"]]\nsay result.length\nexit\n'],
  ["join-literal", 'let result = [false] + ["word"]\nsay result.length\nexit\n'],
  [
    "join-copy",
    'let original = [false]\nlet copy = original\nlet result = copy + ["word"]\nsay result.length\nexit\n',
  ],
  ["join-compound", 'let left = [false]\nleft += ["word"]\nsay left.length\nexit\n'],
  [
    "join-property",
    'let box = {items: [false]}\nbox.items += ["word"]\nsay box.items.length\nexit\n',
  ],
  ["join-object", 'let box = {items: [false] + ["word"]}\nsay box.items.length\nexit\n'],
  [
    "join-literal-properties",
    'let result = [{child:{n:3}}] + [{child:{n:"a"}}]\nsay result.length\nexit\n',
  ],
  [
    "join-named-properties",
    'let left = [{n:3}]\nlet right = [{n:"a"}]\nlet result = left + right\nsay result[0].n + 2\nexit\n',
  ],
  ["join-read-recovery", 'let left = [3]\nlet result = left + ["a"]\nsay result[0] + 2\nexit\n'],
  ["join-store-recovery", 'let left = [3]\nleft = left + ["a"]\nsay left[0] + 2\nexit\n'],
  [
    "join-later-error",
    'let left = [3]\nlet result = left + ["a"]\nlet check: string = result[0]\nlet wrong: integer = "second"\nexit\n',
  ],
  [
    "join-later-element-store",
    'let left = [3]\nlet result = left + ["a"]\nresult[0] = false\nexit\n',
  ],
  [
    "join-nested-recovery",
    'let left = [[3]]\nlet result = left + [["a"]]\nsay result[0][0] + 2\nexit\n',
  ],
  ["join-two-errors", 'let result = [3] + ["a"] + [false]\nlet wrong: integer = "later"\nexit\n'],
  [
    "join-right-skipped",
    'let result = [3] + (["a"] + [false])\nlet wrong: integer = "later"\nexit\n',
  ],
  ["join-add-control", 'let left = [3]\nleft.add("a")\nexit\n'],
  [
    "join-union-method-deferred",
    'let left = [3]\nlet result = left.union(["a"])\nsay result.length\nexit\n',
  ],
  ["join-numeric-control", "let result = [3] + [2.5]\nsay result.length\nexit\n"],
  ["join-null-control", "let result = [3] + [null]\nsay result.length\nexit\n"],
  ["join-empty-control", "let result = [] + [false] + []\nsay result.length\nexit\n"],
  [
    "join-right-union-control",
    'let right: list[integer | string] = ["a"]\nlet result = [3] + right\nsay result.length\nexit\n',
  ],
  [
    "join-left-union-control",
    'let left: list[integer | string] = [3]\nlet result = left + ["a"]\nsay result.length\nexit\n',
  ],
  [
    "join-return-union",
    'function provide: list[integer | boolean] { return [true] }\nlet result = provide() + ["a"]\nsay result.length\nexit\n',
  ],
  [
    "join-own-compound",
    "let box = {first:{items:[3]}}\nbox.first.items += [2]\nsay box.first.items.length\nexit\n",
  ],
  ...SELECTION_STORES,
  [
    "receiver-known-before-host",
    'let box = {first:{last:{random:{n:1}}}}\nbox.first.last = hostValue\nbox.first.last.random.n = "bad"\nexit\n',
  ],
  [
    "receiver-rejected",
    'let box = {first:{last:{random:{n:1}}}}\nbox.first.last = []\nbox.first.last.random.n = "bad"\nexit\n',
  ],
  [
    "receiver-null-chain",
    'let box = {first:null}\nbox.first = {last:null}\nbox.first.last = {random:null}\nbox.first.last.random = {n:1}\nbox.first.last.random.n = "bad"\nexit\n',
  ],
  [
    "receiver-null-copied",
    'let box = {first:null}\nbox.first = {last:null}\nbox.first.last = {n:1}\nlet copy = box\ncopy.first.last.n = "bad"\nexit\n',
  ],
  [
    "rejected-whole-object",
    'let box = {first:{n:1}}\nbox.first = [1]\nbox.first.n = "bad"\nexit\n',
  ],
  [
    "optional-receiver",
    'let box = {first:{n:1}}\nif hostValue { box = null }\nif box != null { box.first.n = "bad" }\nexit\n',
  ],
  ["advice-0-let", 'let start = [3]\nlet result = start + ["a"]\nsay result.length\nexit\n'],
  [
    "advice-0-default",
    'function mix(start = [3]) { return start + ["a"] }\nsay mix().length\nexit\n',
  ],
  ["advice-1-let", "let start = [true]\nlet result = start + [2.5]\nsay result.length\nexit\n"],
  [
    "advice-1-default",
    "function mix(start = [true]) { return start + [2.5] }\nsay mix().length\nexit\n",
  ],
  ["advice-2-let", 'let start = [1 s]\nlet result = start + ["a"]\nsay result.length\nexit\n'],
  [
    "advice-2-default",
    'function mix(start = [1 s]) { return start + ["a"] }\nsay mix().length\nexit\n',
  ],
  ["advice-3-let", "let start = [45 deg]\nlet result = start + [true]\nsay result.length\nexit\n"],
  [
    "advice-3-default",
    "function mix(start = [45 deg]) { return start + [true] }\nsay mix().length\nexit\n",
  ],
  ["advice-4-let", 'let start = [{n:1}]\nlet result = start + ["a"]\nsay result.length\nexit\n'],
  [
    "advice-4-default",
    'function mix(start = [{n:1}]) { return start + ["a"] }\nsay mix().length\nexit\n',
  ],
  [
    "advice-5-let",
    'let start = [[3], null]\nlet result = start + [["a"]]\nsay result.length\nexit\n',
  ],
  [
    "advice-5-default",
    'function mix(start = [[3], null]) { return start + [["a"]] }\nsay mix().length\nexit\n',
  ],
  [
    "advice-6-let",
    'let start = [[[3]], [null], null]\nlet result = start + [[["a"]]]\nsay result.length\nexit\n',
  ],
  [
    "advice-6-default",
    'function mix(start = [[[3]], [null], null]) { return start + [[["a"]]] }\nsay mix().length\nexit\n',
  ],
  [
    "advice-7-let",
    'let start = [3, hostValue / 2]\nlet result = start + ["a"]\nsay result.length\nexit\n',
  ],
  [
    "advice-7-default",
    'function mix(start = [3, hostValue / 2]) { return start + ["a"] }\nsay mix().length\nexit\n',
  ],
  [
    "advice-8-let",
    'let start = [[3, hostValue / 2]]\nlet result = start + [["a"]]\nsay result.length\nexit\n',
  ],
  [
    "advice-8-default",
    'function mix(start = [[3, hostValue / 2]]) { return start + [["a"]] }\nsay mix().length\nexit\n',
  ],
  [
    "advice-nullable",
    'let start: list[integer?] = [3]\nlet result = start + ["a"]\nstart.add(null)\nsay result.length\nexit\n',
  ],
  [
    "advice-union",
    'let start: list[integer | boolean] = [3]\nlet result = start + ["a"]\nstart.add(false)\nsay result.length\nexit\n',
  ],
  [
    "advice-later-number",
    'let start = [3]\nlet result = start + ["a"]\nstart.add(2.5)\nsay result.length\nexit\n',
  ],
  [
    "advice-later-null",
    'let start = [3]\nlet result = start + ["a"]\nstart.add(null)\nsay result.length\nexit\n',
  ],
  [
    "advice-destination-null",
    'let start = [3]\nlet result = start + ["a"]\nresult.add(null)\nsay result.length\nexit\n',
  ],
  [
    "advice-destination-number",
    'let start = [3]\nlet result = start + ["a"]\nresult.add(2.5)\nsay result.length\nexit\n',
  ],
];

// review.mjs's growth: a chain of k selections, each stored from null
export const shapes = {
  chain: (k) => {
    const lines = ["let box = {first:null}"];
    for (let depth = 1; depth <= k; depth++)
      lines.push(`box${".first".repeat(depth)} = {first:null}`);
    lines.push("exit");
    return lines.join("\n") + "\n";
  },
};
export const sizes = [16, 32, 64];
export const checks = ["publication"];

// The pasted forms review.mjs's paste task compiled (`paste.jsonl`): each case's TSV044 suggestion of that compiler
// written in, from its results.
const captured = [
  [
    "source-00130",
    'function merge(a: list[integer | string], b) { return a + b }\nlet result = merge([3], ["a"])\nsay result.length\nexit\n',
  ],
  [
    "source-00131",
    'let result: list[integer | string] = [3, hostValue] + ["a"] + [4]\nsay result.length\nexit\n',
  ],
  [
    "source-00132",
    'let result: list[integer | string] = [3] + (["a"] + [4])\nsay result[0] + 2\nexit\n',
  ],
  [
    "source-00133",
    'let tail = [3]\nlet result: list[integer | string] = [4] + (tail + ["a"])\nsay result.length\nexit\n',
  ],
  [
    "source-00134",
    'let tail: list[integer | string] = [3]\nlet result: list[integer | string] = [4] + (tail + ["a"])\nsay result.length\nexit\n',
  ],
  [
    "source-00135",
    'let left: list[integer | string | null] = [3]\nlet result = left + ["a"] + [null]\nsay result.length\nexit\n',
  ],
  [
    "source-00136",
    'let left: list[number | duration | calendarDuration | angle | string] = [3, hostValue / 2]\nlet result = left + ["a"]\nsay result.length\nexit\n',
  ],
  [
    "source-00137",
    'let left: list[list[integer | string]] = [[3]]\nlet result = left + [["a"]]\nsay result.length\nexit\n',
  ],
  [
    "source-00138",
    'let result: list[boolean | string] = [false] + ["word"]\nsay result.length\nexit\n',
  ],
  [
    "source-00139",
    'let original = [false]\nlet copy: list[boolean | string] = original\nlet result = copy + ["word"]\nsay result.length\nexit\n',
  ],
  [
    "source-00140",
    'let left: list[boolean | string] = [false]\nleft += ["word"]\nsay left.length\nexit\n',
  ],
  [
    "source-00141",
    'let left: list[integer | string] = [3]\nlet result = left + ["a"]\nsay result[0] + 2\nexit\n',
  ],
  [
    "source-00142",
    'let left: list[integer | string] = [3]\nleft = left + ["a"]\nsay left[0] + 2\nexit\n',
  ],
  [
    "source-00143",
    'let left: list[integer | string] = [3]\nlet result = left + ["a"]\nlet check: string = result[0]\nlet wrong: integer = "second"\nexit\n',
  ],
  [
    "source-00144",
    'let left: list[integer | string] = [3]\nlet result = left + ["a"]\nresult[0] = false\nexit\n',
  ],
  [
    "source-00145",
    'let left: list[list[integer | string]] = [[3]]\nlet result = left + [["a"]]\nsay result[0][0] + 2\nexit\n',
  ],
  [
    "source-00146",
    'let result: list[integer | string | boolean] = [3] + ["a"] + [false]\nlet wrong: integer = "later"\nexit\n',
  ],
  [
    "source-00147",
    'let result: list[integer | string | boolean] = [3] + (["a"] + [false])\nlet wrong: integer = "later"\nexit\n',
  ],
  [
    "source-00148",
    'function provide: list[integer | boolean] { return [true] }\nlet result: list[integer | boolean | string] = provide() + ["a"]\nsay result.length\nexit\n',
  ],
  [
    "source-00149",
    'let start: list[integer | string] = [3]\nlet result = start + ["a"]\nsay result.length\nexit\n',
  ],
  [
    "source-00150",
    'function mix(start: list[integer | string] = [3]) { return start + ["a"] }\nsay mix().length\nexit\n',
  ],
  [
    "source-00151",
    "let start: list[boolean | number] = [true]\nlet result = start + [2.5]\nsay result.length\nexit\n",
  ],
  [
    "source-00152",
    "function mix(start: list[boolean | number] = [true]) { return start + [2.5] }\nsay mix().length\nexit\n",
  ],
  [
    "source-00153",
    'let start: list[duration | string] = [1 s]\nlet result = start + ["a"]\nsay result.length\nexit\n',
  ],
  [
    "source-00154",
    'function mix(start: list[duration | string] = [1 s]) { return start + ["a"] }\nsay mix().length\nexit\n',
  ],
  [
    "source-00155",
    "let start: list[angle | boolean] = [45 deg]\nlet result = start + [true]\nsay result.length\nexit\n",
  ],
  [
    "source-00156",
    "function mix(start: list[angle | boolean] = [45 deg]) { return start + [true] }\nsay mix().length\nexit\n",
  ],
  [
    "source-00157",
    'let start: list[object | string] = [{n:1}]\nlet result = start + ["a"]\nsay result.length\nexit\n',
  ],
  [
    "source-00158",
    'function mix(start: list[object | string] = [{n:1}]) { return start + ["a"] }\nsay mix().length\nexit\n',
  ],
  [
    "source-00159",
    'let start: list[list[integer | string]?] = [[3], null]\nlet result = start + [["a"]]\nsay result.length\nexit\n',
  ],
  [
    "source-00160",
    'function mix(start: list[list[integer | string]?] = [[3], null]) { return start + [["a"]] }\nsay mix().length\nexit\n',
  ],
  [
    "source-00161",
    'let start: list[list[list[integer | string]?]?] = [[[3]], [null], null]\nlet result = start + [[["a"]]]\nsay result.length\nexit\n',
  ],
  [
    "source-00162",
    'function mix(start: list[list[list[integer | string]?]?] = [[[3]], [null], null]) { return start + [[["a"]]] }\nsay mix().length\nexit\n',
  ],
  [
    "source-00163",
    'let start: list[number | duration | calendarDuration | angle | string] = [3, hostValue / 2]\nlet result = start + ["a"]\nsay result.length\nexit\n',
  ],
  [
    "source-00164",
    'function mix(start: list[number | duration | calendarDuration | angle | string] = [3, hostValue / 2]) { return start + ["a"] }\nsay mix().length\nexit\n',
  ],
  [
    "source-00165",
    'let start: list[list[number | duration | calendarDuration | angle | string]] = [[3, hostValue / 2]]\nlet result = start + [["a"]]\nsay result.length\nexit\n',
  ],
  [
    "source-00166",
    'function mix(start: list[list[number | duration | calendarDuration | angle | string]] = [[3, hostValue / 2]]) { return start + [["a"]] }\nsay mix().length\nexit\n',
  ],
  [
    "source-00167",
    'let start: list[integer | string | null] = [3]\nlet result = start + ["a"]\nstart.add(null)\nsay result.length\nexit\n',
  ],
  [
    "source-00168",
    'let start: list[integer | boolean | string] = [3]\nlet result = start + ["a"]\nstart.add(false)\nsay result.length\nexit\n',
  ],
  [
    "source-00169",
    'let start: list[number | string] = [3]\nlet result = start + ["a"]\nstart.add(2.5)\nsay result.length\nexit\n',
  ],
  [
    "source-00170",
    'let start: list[integer | string | null] = [3]\nlet result = start + ["a"]\nresult.add(null)\nsay result.length\nexit\n',
  ],
  [
    "source-00171",
    'let start: list[number | string] = [3]\nlet result = start + ["a"]\nresult.add(2.5)\nsay result.length\nexit\n',
  ],
];
export const cases = [...reviewed, ...captured];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node review.mjs cases", "R/astra-m4-i1272-review/run-cases.sh:4"],
    ["node review.mjs paste", "R/astra-m4-i1272-review/run-cases.sh:5"],
    ["node review.mjs growth", "R/astra-m4-i1272-review/run-growth.sh:4"],
  ],
  sources: 174,
  sha256: "069ab796137b7e0e8f25bf371eca33e0727dbadeeea939187bae7408a11f22bd",
  dropped: [
    [
      "8f7eef8342525556df13e59dce385c1e5632c0633cf302a5fdab107462fffc52",
      "TSV001 is incidental: the origin tests an invalid property store through a function parameter, not duplicate-name rejection. Parameter box collides with top-level box. (R/astra-m4-i1272-review/review.mjs:126)",
    ],
  ],
};
