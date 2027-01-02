// #1241: the pasted forms of its own cases that ask an integer or show a button and passed, as own.json and keys.json
// record them; compiled without globals.
export const cases = [
  [
    "072-0-1",
    'let ns: list[integer?] = [2, null]\nlet response = askInteger("${(ns[1] otherwise 0) + 1}")\nexit\n',
  ],
  [
    "072-0-2",
    'let ns: list[integer?] = [2, null]\nlet pressed = showButton "${(ns[1] otherwise 0) + 1}"\nexit\n',
  ],
  ["072-0-3", '\nlet converted: duration = (askInteger("Count")) s\nsay converted\nexit\n'],
  ["072-0-4", '\nlet converted: duration = [(showButton "Go")].length s\nsay converted\nexit\n'],
  [
    "072-0-5",
    'let ns: dict[string, integer?] = dict{ok: null, other: 2}\nlet response = askInteger("${(ns["ok"] otherwise 0) + 1}")\nexit\n',
  ],
  [
    "072-0-6",
    'let ns: dict[string, integer?] = dict{ok: null, other: 2}\nlet pressed = showButton "${(ns["ok"] otherwise 0) + 1}"\nexit\n',
  ],
];

// the globals the recorded run passed
export const globals = [];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "- `node evidence/interactions.mjs`: all **six** offered interaction forms resume to a halted script without failure; this includes the operation after the ask/button, not merely reaching a pause.",
      "R/astra-m4-i1241-review-r2/report.md:43",
    ],
    [
      "- `node evidence/interactions.mjs`: all **six** offered interaction forms resume to a halted script without failure; this includes the operation after the ask/button, not merely reaching a pause.",
      "R/astra-m4-i1241-review-r2.md:43",
    ],
  ],
  sources: 6,
  sha256: "889f90fc72da67944e119db37de842664e34248bccf0beb341922f00abd56900",
};
