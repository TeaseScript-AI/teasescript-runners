// captured verify inputs; #1273.
const generated = [
  ["original-1", 'let xs: set[integer] = set["wrong"]\nexit\n'],
  ["original-2", 'let xs: set[integer] = set["wrong"]\nlet v: integer = hostValue\nexit\n'],
  ["original-3", 'let v: integer = hostValue\nlet xs: set[integer] = set["wrong"]\nexit\n'],
  [
    "original-4",
    'function f {\n let v: integer = hostValue\n let xs: set[integer] = set["wrong"]\n}\nf()\nexit\n',
  ],
  [
    "original-5",
    'function f {\n let v: integer = hostValue\n}\nlet xs: set[integer] = set["wrong"]\nf()\nexit\n',
  ],
  [
    "original-6",
    'function f {\n let v: integer = hostValue\n return 1\n}\nlet xs: set[integer] = set["wrong", f()]\nexit\n',
  ],
  [
    "original-7",
    'function f {\n let v: integer = hostValue\n}\nfunction g {\n let xs: set[integer] = set["wrong"]\n}\nf()\ng()\nexit\n',
  ],
  [
    "original-8",
    'function bad { return true }\nlet v: integer = hostValue\nlet xs: set[integer] = set["wrong", bad()]\nexit\n',
  ],
  [
    "original-9",
    'function bad { return true }\nfunction f {\n let v: integer = hostValue\n let xs: set[integer] = set["wrong", bad()]\n}\nf()\nexit\n',
  ],
  [
    "original-10",
    'let v: integer = hostValue\nlet xs: set[integer] = set["wrong", hostValue + 1]\nexit\n',
  ],
  [
    "original-11",
    'function f {\n let v: integer = hostValue\n let xs: set[integer] = set["wrong", hostValue + 1]\n}\nf()\nexit\n',
  ],
  [
    "original-12",
    'let v: integer = hostValue\nlet xs: set[integer] = set["wrong", hostValue.length]\nexit\n',
  ],
  [
    "original-13",
    'function hide(n) { return n }\nlet v: integer = hostValue\nlet ns: integer? = hide(null)\nlet xs: set[integer] = set["wrong", ns + 1]\nexit\n',
  ],
  ["original-14", '\nlet xs: set[integer] = set["wrong"]\nexit\n'],
  [
    "original-15",
    'function f {\n let v: integer = hostValue\n let inside: set[integer] = set["wrong"]\n}\nlet outside: set[integer] = set["wrong"]\nf()\nexit\n',
  ],
  [
    "original-16",
    'function bad { return null }\nlet v: integer = hostValue\nlet xs: set[integer] = set["wrong", bad() + 1]\nexit\n',
  ],
];

export const checks = ["publication"];

// The six fixed declarations verify.mjs compiled through the public and the core routes.
const captured = [
  ["missed_other_null", 13],
  ["callee_nullable", 16],
  ["hidden_unknown", 10],
  ["function_inside", 4],
  ["function_outside", 5],
  ["call_in_initializer", 6],
].map(([label, original]) => [
  `${label}/fixed`,
  generated[original - 1][1].replace("xs: set[integer]", "xs: set[integer | string]"),
]);
export const cases = [...generated, ...captured];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "SX_HEAVY_MEM=2G SX_HEAVY_SWAP=0 node <evidence>/verify.mjs",
      "R/astra-m4-i1268-review-r3.md:53",
    ],
  ],
  sources: 22,
  sha256: "04e8f946e5cd2b597dd552d66f2db60813888bbd6b76a35de7c9ef01a6b603ac",
};
