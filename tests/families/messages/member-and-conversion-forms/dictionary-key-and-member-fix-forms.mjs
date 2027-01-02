// #1241: its own member, conversion and list cases and the forms it pasted into them, in the whole run and the
// `ONLY=key-` correction (the forms as `own.json` and `keys.json` record them). The originals it read come from an
// earlier run. A form with a compile error was only compiled, without globals.

const CONTEXTS = [
  ["object", "({n: @}).n"],
  ["list", "[@, 1].length"],
  ["set", "set[@, 1].length"],
  ["dict-key", 'dict{["${@}"]: 1}.length'],
  ["interpolation", '"${@}${1}".length'],
  ["ask-prompt", 'askInteger("${@}")'],
  ["ask-prefill", 'askInteger("Count", prefill: @)'],
  ["say", '[say("${@}", instant)].length'],
  ["button", '[(showButton "${@}")].length'],
  ["call", "identity(@)"],
];
const CONVERSIONS = [
  ["dict-missing", "let d = dict{ok: 2}", 'd["gone"]'],
  ["dict-present", "let d = dict{ok: 2}", 'd["ok"]'],
  ["index-missing", "let ns = [2]", "ns[5]"],
  ["index-present", "let ns = [2]", "ns[0]"],
].flatMap(([access, first, read]) => [
  ...["duration", "angle", "string"].map((type) => [
    `${access}:${type}`,
    `${first}\nlet converted: ${type} = ${read}\nsay converted\nexit\n`,
  ]),
  ...CONTEXTS.map(([context, form]) => [
    `${access}:${context}`,
    `${first}\nfunction identity(v: integer) { return v }\nlet converted: duration = ${form.replace("@", read)}\nsay converted\nexit\n`,
  ]),
]);

// each nullable read at each use, named by its use; where the run pasted its `otherwise 0` fix, the fix after it,
// named by the run's running number, which counts both
const NULLABLE_USES = [
  "repeat @ {}",
  "say @ + 1",
  "let val: integer = @\nsay val",
  'let shown = say("${@ + 1}", instant)',
  'let response = askInteger("${@ + 1}")',
  'let pressed = showButton "${@ + 1}"',
  "function outer(v: integer) { say v }\nouter(@)",
];
const nullableReads = (run, firstNumber, subjects) => {
  let number = firstNumber;
  return subjects.flatMap(([subject, declaration, read, fix]) =>
    NULLABLE_USES.flatMap((use) => {
      const at = (value) => `${declaration}\n${use.replace("@", value)}\nexit\n`;
      const unfixed = [`${subject}:${use}`, at(read)];
      number++;
      if (!fix) return [unfixed];
      const fixed = at(use.includes("@ +") ? `(${read} otherwise 0)` : `${read} otherwise 0`);
      return [unfixed, [`${run}-${number++}`, fixed, ...(fix === "uncompiled" ? [[]] : [])]];
    }),
  );
};
export const cases = [
  ["18-own-historical-6", 'let bag = ["one"]\nbag.clear()\nsay bag.join()\nexit\n'],
  ["18-own-historical-9", "let bag = [1, 1.5]\nsay bag.join()\nexit\n"],
  ["18-own-historical-11", 'let bag = ["a", null]\nsay bag.join()\nexit\n'],
  ["18-own-historical-13", 'let txt = "a"\nsay txt.length\nexit\n'],
  ["18-own-historical-15", 'let txt = "a"\nlet n: integer = txt.length\nexit\n'],
  ["18-own-historical-19", 'let txt = "a"\nsay -(txt.length + 2)\nexit\n'],
  ["18-own-historical-22", 'let txt = "a"\nsay "answer=${txt.length + 2}"\nexit\n'],
  ["18-own-historical-24", 'let txt = "a"\nsay (txt.length + 2) * 3\nexit\n'],
  ["18-own-historical-29", 'let txt = "a"\nrepeat txt.length { say "once" }\nexit\n'],
  ["18-own-historical-34", 'let txt = " a "\nsay txt.trim()\nexit\n'],
  ["18-own-historical-36", 'let txt = " a "\nsay (txt.trim()).length\nexit\n'],
  ["18-own-historical-38", 'let txt = " a "\nsay "${txt.trim()}"\nexit\n'],
  ["18-own-historical-48", "let bag = [2]\nsay bag + ((4..6).toList())\nexit\n"],
  [
    "18-own-historical-50",
    "let bag = [2]\nlet xs: list[integer] = bag + ((4..6).toList())\nexit\n",
  ],
  ["18-own-historical-54", "let bag = [2]\nsay (bag + ((4..6).toList())).length\nexit\n"],
  ["18-own-historical-56", "let bag = [2]\nsay 1 + (bag + ((4..6).toList())).length\nexit\n"],
  ["18-own-historical-58", "\nlet v: duration = (-2) s\nsay v\nexit\n"],
  ["18-own-historical-60", "\nlet v: angle = (1 + 2) deg\nsay v\nexit\n"],
  ["18-own-historical-62", '\nlet v: date = toDate("2028-03-10")\nsay v\nexit\n'],
  ["18-own-historical-65", '\nlet v: time = toTime("18:30")\nsay v\nexit\n'],
  ["18-own-historical-67", '\nlet v: datetime = toDateTime("2028-03-10T18:30")\nsay v\nexit\n'],
  ["18-own-historical-69", 'let labels = ["a", null]\nsay (labels[1] otherwise "").length\nexit\n'],
  [
    "18-own-historical-71",
    'let labels = ["a", null]\nsay -(labels[1] otherwise "").length\nexit\n',
  ],
  [
    "18-own-historical-78",
    'let labels = ["a", null]\nfunction parseIt(input: string) { say toInteger(input, default: (labels[1] otherwise "").length) }\nparseIt("bad")\nexit\n',
  ],
  [
    "18-own-historical-81",
    'let labels = ["a", null]\nfunction take(p) { say p }\ntake((labels[1] otherwise "").length)\nexit\n',
  ],
  [
    "18-own-historical-83",
    'let labels = ["a", null]\nsay ((labels[1] otherwise "").length is integer)\nexit\n',
  ],
  [
    "18-own-historical-85",
    'let labels = ["a", null]\nlet n = (labels[1] otherwise "").length\nsay n\nexit\n',
  ],
  [
    "18-own-historical-87",
    "let flags = [true, null]\nsay ((flags[1] otherwise false) and true) is boolean\nexit\n",
  ],
  ...CONVERSIONS,
  ['dict-missing:ds["gone"] + 2say @', 'let ds = dict{ok: [1]}\nsay ds["gone"] + 2\nexit\n'],
  [
    'dict-missing:ds["gone"] + 2let val = @\nsay val',
    'let ds = dict{ok: [1]}\nlet val = ds["gone"] + 2\nsay val\nexit\n',
  ],
  ['dict-missing:2 + ds["gone"]say @', 'let ds = dict{ok: [1]}\nsay 2 + ds["gone"]\nexit\n'],
  [
    'dict-missing:2 + ds["gone"]let val = @\nsay val',
    'let ds = dict{ok: [1]}\nlet val = 2 + ds["gone"]\nsay val\nexit\n',
  ],
  ['dict-present:ds["ok"] + 2say @', 'let ds = dict{ok: [1]}\nsay ds["ok"] + 2\nexit\n'],
  [
    'dict-present:ds["ok"] + 2let val = @\nsay val',
    'let ds = dict{ok: [1]}\nlet val = ds["ok"] + 2\nsay val\nexit\n',
  ],
  ['dict-present:2 + ds["ok"]say @', 'let ds = dict{ok: [1]}\nsay 2 + ds["ok"]\nexit\n'],
  [
    'dict-present:2 + ds["ok"]let val = @\nsay val',
    'let ds = dict{ok: [1]}\nlet val = 2 + ds["ok"]\nsay val\nexit\n',
  ],
  ["index-missing:lists[7] + 2say @", "let lists = [[1]]\nsay lists[7] + 2\nexit\n"],
  [
    "index-missing:lists[7] + 2let val = @\nsay val",
    "let lists = [[1]]\nlet val = lists[7] + 2\nsay val\nexit\n",
  ],
  ["index-missing:2 + lists[7]say @", "let lists = [[1]]\nsay 2 + lists[7]\nexit\n"],
  [
    "index-missing:2 + lists[7]let val = @\nsay val",
    "let lists = [[1]]\nlet val = 2 + lists[7]\nsay val\nexit\n",
  ],
  ["index-present:lists[0] + 2say @", "let lists = [[1]]\nsay lists[0] + 2\nexit\n"],
  [
    "index-present:lists[0] + 2let val = @\nsay val",
    "let lists = [[1]]\nlet val = lists[0] + 2\nsay val\nexit\n",
  ],
  ["index-present:2 + lists[0]say @", "let lists = [[1]]\nsay 2 + lists[0]\nexit\n"],
  [
    "index-present:2 + lists[0]let val = @\nsay val",
    "let lists = [[1]]\nlet val = 2 + lists[0]\nsay val\nexit\n",
  ],
  ["dict-missing:size", 'let d = dict{ok: "hi"}\nsay d["gone"].size\nexit\n'],
  ["dict-missing:trim", 'let d = dict{ok: "hi"}\nsay d["gone"].trim\nexit\n'],
  ["dict-missing:length()", 'let d = dict{ok: "hi"}\nsay d["gone"].length()\nexit\n'],
  ["dict-present:size", 'let d = dict{ok: "hi"}\nsay d["ok"].size\nexit\n'],
  ["dict-present:trim", 'let d = dict{ok: "hi"}\nsay d["ok"].trim\nexit\n'],
  ["dict-present:length()", 'let d = dict{ok: "hi"}\nsay d["ok"].length()\nexit\n'],
  ["index-missing:size", 'let labels = ["hi"]\nsay labels[5].size\nexit\n'],
  ["index-missing:trim", 'let labels = ["hi"]\nsay labels[5].trim\nexit\n'],
  ["index-missing:length()", 'let labels = ["hi"]\nsay labels[5].length()\nexit\n'],
  ["index-present:size", 'let labels = ["hi"]\nsay labels[0].size\nexit\n'],
  ["index-present:trim", 'let labels = ["hi"]\nsay labels[0].trim\nexit\n'],
  ["index-present:length()", 'let labels = ["hi"]\nsay labels[0].length()\nexit\n'],
  ...nullableReads("18-own-historical", 183, [
    ["index-null", "let ns: list[integer?] = [2, null]", "ns[1]", "pasted"],
    ["key-null", "let ns: dict[string, integer?] = dict{ok: null}", 'ns["ok"]'],
    ["index-absent", "let ns: list[integer?] = [2, null]", "ns[9]", "uncompiled"],
    ["key-absent", "let ns: dict[string, integer?] = dict{ok: null}", 'ns["gone"]'],
  ]),
  [
    "null-property",
    "let boxes = [{n: 2}, null]\nlet box = boxes[1]\nlet converted: duration = box.n\nsay converted\nexit\n",
  ],
  [
    "18-own-historical-226",
    "let boxes = [{n: 2}, null]\nlet box = boxes[1]\nlet converted: duration = box.n s\nsay converted\nexit\n",
    [],
  ],
  [
    "18-own-historical-227",
    "let boxes = [{n: 2}, null]\nlet box = boxes[1]\nlet converted: duration = box otherwise ....n\nsay converted\nexit\n",
    [],
  ],
  [
    "missing-property",
    "let boxes = [{n: 2}, {other: 1}]\nlet box = boxes[1]\nlet converted: duration = box.n\nsay converted\nexit\n",
  ],
  [
    "null-list-property",
    "let bags = [{items: [1]}, null]\nlet bag = bags[1]\nsay bag.items + 2\nexit\n",
  ],
  [
    "18-own-historical-230",
    "let bags = [{items: [1]}, null]\nlet bag = bags[1]\nsay bag otherwise ....items + 2\nexit\n",
    [],
  ],
  [
    "18-own-historical-231",
    "let bags = [{items: [1]}, null]\nlet bag = bags[1]\nsay bag.items + [2]\nexit\n",
    [],
  ],
  [
    "18-own-historical-232",
    "let bags = [{items: [1]}, null]\nlet bag = bags[1]\nbag.items.add(2)\nsay bag.items\nexit\n",
    [],
  ],
  ["empty-last-list", "let bags = [[1]]\nbags.clear()\nsay bags.last + 2\nexit\n"],
  ["plain-number", "let n = 2\nlet converted: duration = n\nsay converted\nexit\n"],
  ["18-own-historical-235", "let n = 2\nlet converted: duration = n s\nsay converted\nexit\n"],
  ["plain-member", 'let t = "hi"\nsay t.size\nexit\n'],
  ["18-own-historical-237", 'let t = "hi"\nsay t.length\nexit\n'],
  ["plain-list", "let xs = [1]\nsay xs + 2\nexit\n"],
  ["18-own-historical-239", "let xs = [1]\nsay xs + [2]\nexit\n"],
  ["18-own-historical-240", "let xs = [1]\nxs.add(2)\nsay xs\nexit\n"],
  ["object-member", 'let obj = {text: "hi"}\nsay obj.text.size\nexit\n'],
  ["18-own-historical-242", 'let obj = {text: "hi"}\nsay obj.text.length\nexit\n'],
  ["plain-ask", '\nlet converted: duration = askInteger("Count")\nsay converted\nexit\n'],
  [
    "18-own-historical-244",
    '\nlet converted: duration = (askInteger("Count")) s\nsay converted\nexit\n',
  ],
  [
    "plain-say",
    '\nlet converted: duration = [say("hello", instant)].length\nsay converted\nexit\n',
  ],
  [
    "18-own-historical-246",
    '\nlet converted: duration = [say("hello", instant)].length s\nsay converted\nexit\n',
  ],
  ["plain-button", '\nlet converted: duration = [(showButton "Go")].length\nsay converted\nexit\n'],
  [
    "18-own-historical-248",
    '\nlet converted: duration = [(showButton "Go")].length s\nsay converted\nexit\n',
  ],
  ...nullableReads("18-keys-corrected", 1, [
    ["key-null", "let ns: dict[string, integer?] = dict{ok: null, other: 2}", 'ns["ok"]', "pasted"],
    [
      "key-absent",
      "let ns: dict[string, integer?] = dict{ok: null, other: 2}",
      'ns["gone"]',
      "uncompiled",
    ],
  ]),
];

// the globals the recorded run passed
export const globals = ["hostValue"];
// the legacy checker's `otherwise ...` offer pasted with its placeholder (#1273), a witness that it does not compile
export const meantUnparsed = {
  "18-own-historical-227": "the offered `otherwise ...` pasted",
  "18-own-historical-230": "the offered `otherwise ...` pasted",
};

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node evidence/own.mjs",
      "R/astra-m4-i1241-review-r2/report.md:42, R/astra-m4-i1241-review-r2.md:42, R/astra-m4-i1241-review-r2/commands.json:25",
    ],
    [
      "ONLY=key- OUTPUT=keys node evidence/own.mjs",
      "R/astra-m4-i1241-review-r2/report.md:42, R/astra-m4-i1241-review-r2.md:42, R/astra-m4-i1241-review-r2/commands.json:33",
    ],
  ],
  sources: 202,
  sha256: "285ade7d70dbf94732a537f1f14838500deeb6de620969bd1c6c199f91b656be",
};
