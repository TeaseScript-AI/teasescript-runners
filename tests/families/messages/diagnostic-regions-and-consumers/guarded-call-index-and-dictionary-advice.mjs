// guard-call-say, guard-call-repeat and related fixed cases; #1268.
const generated = (() => {
  const cases = [];
  const add = (name, source) => cases.push([name, source + "\nexit\n"]);
  const setup = "let a = [7, null]\nfunction selectAmount { return a[1] }";
  const s = "selectAmount()";
  for (const [site, line] of [
    ["say", `say 2 * ${s}`],
    ["repeat", `repeat ${s} { say "r" }`],
    ["condition", `if ${s} <= 7 { say "yes" }`],
    ["lazy", `if false and ${s} > 1 { say 0 }`],
    ["declaration", `let answer = ${s} + 2`],
    ["divisor", `say 20 / (${s} + 1)`],
  ])
    add(`guard-call-${site}`, `${setup}\n${line}`);
  add("typed-date-literal", 'let dayValue: date = "2026-05-12"\nsay dayValue');
  add("typed-date-invalid", 'let dayValue: date = "not a date"\nsay dayValue');
  for (const [label, body] of [
    ["call-case", 'let t = " Ab "\nsay t.toUpperCase()'],
    ["call-case-numeric", 'let t = " Ab "\nsay t.toUpperCase() + 1'],
    ["call-case-string", 'let t = " Ab "\nsay "Prefix " + t.toUpperCase()'],
    [
      "call-case-argument",
      'let t = " Ab "\nfunction greet(p: string) { say p }\ngreet(t.toUpperCase())',
    ],
    ["call-case-child", 'let ts = [" Ab "]\nsay ts[0].toUpperCase()'],
    ["call-case-missing", 'let t = dict{a:" Ab "}\nsay t["missing"].toUpperCase()'],
    [
      "call-case-union",
      'let ts: list[string | integer] = ["x",1]\nlet t = ts[1]\nsay t.toUpperCase()',
    ],
    ["call-case-null", 'let ts = ["x",null]\nlet t = ts[1]\nsay t.toUpperCase()'],
    ["later-failure", 'let n = 4\nn = "four"\nrepeat n {}'],
    ["parameter-later", 'function countTimes(n: integer = 2) { repeat n {} }\ncountTimes("two")'],
    ["same-site-store", 'let t = "text"\nlet answer: string = t.toUpperCase()\nsay answer'],
    ["same-site-op", "let d = 2 s\nlet answer: number = 7 / d.seconds\nsay answer"],
    ["inside-other-error", "let d = 2 s\nlet answer: string = 7 / d.seconds\nsay answer"],
    ["known-zero-own", "let d = 0 s\nsay 7 / d.seconds"],
    ["dict-lists-values", 'let d = dict{a:[1]}\nsay "${d}"'],
    ["dict-empty-values", 'let d: dict[string, integer] = dict{}\nsay "${d}"'],
    ["check-same-sentence", "let ns = [2,null]\nlet n = ns[1]\nsay n * 7"],
  ])
    add(label, body);
  return cases;
})();
export const checks = ["publication"];

// The pasted forms its public check compiled, as its results record them.
const captured = [
  [
    "case-extra-results.json/0/orders/0/rows/0/forms/0/fixed",
    "let a = [7, null]\nfunction selectAmount { return a[1] }\nsay 2 * (selectAmount() otherwise 0)\nexit\n",
  ],
  [
    "case-extra-results.json/1/orders/0/rows/0/forms/0/fixed",
    'let a = [7, null]\nfunction selectAmount { return a[1] }\nlet value = selectAmount()\nif value != null { repeat value { say "r" } }\nexit\n',
  ],
  [
    "case-extra-results.json/1/orders/0/rows/0/forms/1/fixed",
    'let a = [7, null]\nfunction selectAmount { return a[1] }\nrepeat selectAmount() otherwise 0 { say "r" }\nexit\n',
  ],
  [
    "case-extra-results.json/2/orders/0/rows/0/forms/0/fixed",
    'let a = [7, null]\nfunction selectAmount { return a[1] }\nlet value = selectAmount()\nif value != null { if value <= 7 { say "yes" } }\nexit\n',
  ],
  [
    "case-extra-results.json/2/orders/0/rows/0/forms/1/fixed",
    'let a = [7, null]\nfunction selectAmount { return a[1] }\nif (selectAmount() otherwise 0) <= 7 { say "yes" }\nexit\n',
  ],
  [
    "case-extra-results.json/3/orders/0/rows/0/forms/0/fixed",
    "let a = [7, null]\nfunction selectAmount { return a[1] }\nif false and (selectAmount() otherwise 0) > 1 { say 0 }\nexit\n",
  ],
  [
    "case-extra-results.json/4/orders/0/rows/0/forms/0/fixed",
    "let a = [7, null]\nfunction selectAmount { return a[1] }\nlet answer = (selectAmount() otherwise 0) + 2\nexit\n",
  ],
  [
    "case-extra-results.json/6/orders/0/rows/0/forms/0/fixed",
    'let dayValue: date = toDate("2026-05-12")\nsay dayValue\nexit\n',
  ],
  [
    "case-extra-results.json/8/orders/0/rows/0/forms/0/fixed",
    'let t = " Ab "\nsay t.uppercase()\nexit\n',
  ],
  [
    "case-extra-results.json/9/orders/0/rows/1/forms/0/fixed",
    'let t = " Ab "\nlet value = t.toUpperCase()\nif value is number { say value + 1 }\nexit\n',
  ],
  [
    "case-extra-results.json/10/orders/0/rows/0/forms/0/fixed",
    'let t = " Ab "\nsay "Prefix " + t.uppercase()\nexit\n',
  ],
  [
    "case-extra-results.json/11/orders/0/rows/1/forms/0/fixed",
    'let t = " Ab "\nfunction greet(p: string) { say p }\ngreet(t.uppercase())\nexit\n',
  ],
  [
    "case-extra-results.json/16/orders/0/rows/0/forms/0/fixed",
    'let n: integer | string = 4\nn = "four"\nrepeat n {}\nexit\n',
  ],
  [
    "case-extra-results.json/17/orders/0/rows/0/forms/0/fixed",
    'function countTimes(n: integer | string = 2) { repeat n {} }\ncountTimes("two")\nexit\n',
  ],
  [
    "case-extra-results.json/18/orders/0/rows/1/forms/0/fixed",
    'let t = "text"\nlet answer: string = t.uppercase()\nsay answer\nexit\n',
  ],
  [
    "case-extra-results.json/19/orders/0/rows/0/forms/0/fixed",
    "let d = 2 s\nlet answer: number = 7 / (d / 1 second)\nsay answer\nexit\n",
  ],
  [
    "case-extra-results.json/21/orders/0/rows/0/forms/0/fixed",
    "let d = 0 s\nsay 7 / (d / 1 second)\nexit\n",
  ],
  [
    "case-extra-results.json/24/orders/0/rows/0/forms/0/fixed",
    "let ns = [2,null]\nlet n = ns[1]\nif n != null { say n * 7 }\nexit\n",
  ],
  [
    "case-extra-results.json/24/orders/0/rows/0/forms/1/fixed",
    "let ns = [2,null]\nlet n = ns[1]\nsay (n otherwise 0) * 7\nexit\n",
  ],
];
export const cases = [...generated, ...captured];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node extra.mjs", "R/astra-m4-i1268-review-r4-evidence/COMMANDS.txt:25"]],
  sources: 44,
  sha256: "70433cb3ae42d07cbbcab10179a33582fa4f0dfe07b07fd875ecbaf8f7af4c24",
};
