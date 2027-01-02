// typed-load-default, typed-load-record and related fixed cases.
export const cases = [
  [
    "typed-load-default",
    'let score: integer = load("review.score", default: 9)\nsay score\nexit\n',
  ],
  [
    "typed-load-record",
    'let badge = load("review.badge", default: {caption: "Visitor", rank: 7})\nsay badge.caption\nsay badge.rank\nexit\n',
  ],
  ["unknown-object-store", 'let badge = hostValue\nbadge.rank = 7\nsay "after"\nexit\n'],
  ["unknown-object-store-good", "let badge = hostValue\nbadge.rank = 7\nsay badge.rank\nexit\n"],
  ["unknown-object-read", "let badge = hostValue\nsay badge.rank\nexit\n"],
  ["unknown-count", 'let rounds = hostValue\nrepeat rounds { say "tick" }\nexit\n'],
  ["unknown-null-count", 'let rounds = hostValue\nrepeat rounds { say "tick" }\nexit\n'],
  ["unknown-store", 'let rounds: integer = hostValue\nsay "after"\nexit\n'],
  [
    "unknown-fallback",
    "let choices = [7, null]\nlet rounds = choices[1] otherwise hostValue\nsay rounds\nexit\n",
  ],
  ["unknown-default", 'let rounds = toInteger("wrong", default: hostValue)\nsay rounds\nexit\n'],
  ["unknown-condition", 'let ready = hostValue\nif ready { say "yes" }\nexit\n'],
  ["unknown-show", 'let badge = hostValue\nsay "${badge}"\nexit\n'],
  ["unknown-key", "let prices = dict{tea: 4}\nsay prices[hostValue]\nexit\n"],
  ["unknown-iterable", "for badge in hostValue { say badge }\nexit\n"],
  ["unknown-operation", "say hostValue * 7\nexit\n"],
  ["empty-selection-host", "let badges: list[integer] = hostValue\nsay badges.last\nexit\n"],
];
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node run-host.mjs (no command recorded: its run without arguments)",
      "R/astra-m4-s8d-review-evidence/run-host.mjs",
    ],
  ],
  sources: 15,
  sha256: "7f0a73a5d195c65a6b70d73fe11efaed01889ef4575711d472047fb826403a45",
};
