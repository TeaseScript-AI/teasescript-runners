// captured domains input; #1310.
export const cases = [
  ["original-1", "let nils: list[null] = [null]\nlet result = nils + [1]\nexit\n"],
  ["original-2", "let nils: list[null] = [null]\nlet result = [1] + nils\nexit\n"],
  ["original-3", "let nils: list[null] = [null]\nlet copy = nils\nlet result = copy + [1]\nexit\n"],
  ["original-4", "let nils: list[null] = [null]\nlet copy = nils\nlet result = [1] + copy\nexit\n"],
  [
    "original-5",
    "let nils: list[null] = [null]\nfunction make: list[null] { return nils }\nlet result = make() + [1]\nexit\n",
  ],
  [
    "original-6",
    "let nils: list[null] = [null]\nfunction make: list[null] { return nils }\nlet result = [1] + make()\nexit\n",
  ],
  [
    "original-7",
    "let nils: list[null] = [null]\nfunction make { return nils }\nlet result = make() + [1]\nexit\n",
  ],
  [
    "original-8",
    "let nils: list[null] = [null]\nfunction make { return nils }\nlet result = [1] + make()\nexit\n",
  ],
  ["original-9", "let nils: list[list[null]] = [[null]]\nlet result = nils + [[1]]\nexit\n"],
  ["original-10", "let nils: list[list[null]] = [[null]]\nlet result = [[1]] + nils\nexit\n"],
  [
    "original-11",
    "let nils: list[list[null]] = [[null]]\nlet copy = nils\nlet result = copy + [[1]]\nexit\n",
  ],
  [
    "original-12",
    "let nils: list[list[null]] = [[null]]\nlet copy = nils\nlet result = [[1]] + copy\nexit\n",
  ],
  [
    "original-13",
    "let nils: list[list[null]] = [[null]]\nfunction make: list[list[null]] { return nils }\nlet result = make() + [[1]]\nexit\n",
  ],
  [
    "original-14",
    "let nils: list[list[null]] = [[null]]\nfunction make: list[list[null]] { return nils }\nlet result = [[1]] + make()\nexit\n",
  ],
  [
    "original-15",
    "let nils: list[list[null]] = [[null]]\nfunction make { return nils }\nlet result = make() + [[1]]\nexit\n",
  ],
  [
    "original-16",
    "let nils: list[list[null]] = [[null]]\nfunction make { return nils }\nlet result = [[1]] + make()\nexit\n",
  ],
  [
    "original-17",
    'let u: list[boolean | string] = [true]\nfunction make { return u }\nlet result = (make() + [false]) + ["tail"]\nexit\n',
  ],
  [
    "original-18",
    'let u: list[boolean | string] = [true]\nfunction make { return u }\nlet held = make() + [false]\nlet result = held + ["tail"]\nexit\n',
  ],
  [
    "original-19",
    'let u: list[boolean | string] = [true]\nfunction make { return u }\nlet held = make()\nlet result = held + ["tail"]\nexit\n',
  ],
  [
    "original-20",
    'let u: list[boolean | string] = [true]\nfunction make: list[boolean | string] { return u }\nlet held = make() + [false]\nlet result = held + ["tail"]\nexit\n',
  ],
  ["original-21", 'let u: list = [1]\nlet result = ([2] + u) + ["tail"]\nexit\n'],
  ["original-22", 'let u: list = [1]\nlet held = [2] + u\nlet result = held + ["tail"]\nexit\n'],
  ["original-23", 'let u: list = [1]\nlet result = (u + [2]) + ["tail"]\nexit\n'],
  ["original-24", 'let u: list = [1]\nlet result = [2] + u\nresult += ["tail"]\nexit\n'],
  [
    "original-25",
    'let u: list[boolean | string] = [true]\nfunction make { return u }\nlet held = make()\nheld.add("tail")\nexit\n',
  ],
];

export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node domains.mjs <evidence>/1310/2eba4965c443bbf3a4b945560fd315d7cf736ae4/astra",
      "<evidence>/1310/2eba4965c443bbf3a4b945560fd315d7cf736ae4/README.md:6",
    ],
  ],
  sources: 25,
  sha256: "0a6b9e17f2d86f59b45209dbbf961051e5dca4c5ed852cf3eea91e06c470663f",
};
