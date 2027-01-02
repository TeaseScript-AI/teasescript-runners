// original self-dynamic-split, other-dynamic-split and related inputs.
export const cases = [
  ["self-dynamic-split", 'let xs = hostValue\nxs = toString(xs).split(",")\nexit'],
  ["other-dynamic-split", 'let xs = hostValue\nlet ys = toString(xs).split(",")\nxs = ys\nexit'],
  ["self-null-split", 'let xs = null\nxs = toString(xs).split(",")\nexit'],
  ["other-null-split", 'let xs = null\nlet ys = toString(xs).split(",")\nxs = ys\nexit'],
  ["self-list-set", "let xs = [1]\nxs = xs.toSet()\nexit"],
  ["other-list-set", "let xs = [1]\nlet ys = xs.toSet()\nxs = ys\nexit"],
  ["self-list-split", 'let xs = [1]\nxs = toString(xs).split(",")\nexit'],
  ["self-bound-list-set", "let xs: list[integer] = [1]\nxs = xs.toSet()\nexit"],
  ["self-bound-cross", "let xs: list[integer] | set[string] = [1]\nxs = xs.toSet()\nexit"],
  ["self-form-return", 'let xs = [1]\nxs = askForm("Q", fields: {q: {options: xs}})\nexit'],
  ["self-ignored-input", 'let xs = [1]\nxs = toString("a,b", xs).split(",")\nexit'],
  ["self-split-ref", 'let xs = [1]\nxs = toString(xs).split(",")\nexit'],
  ["self-bound-number", "let xs: list[integer] = [1]\nxs = xs + [2.5]\nexit"],
];
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node own-probe.mjs (no command recorded: its run without arguments)",
      "R/pr-3a-closing-check-files/own-probe.mjs",
    ],
  ],
  sources: 15,
  sha256: "6d823bfc733434eee2f7f90a8bb52e0c06b37d0d714de219e037a233982b589b",
  dropped: [
    [
      "0e3c0d41cf283ca87821d5618c18406b0bc91056271d01dfb261a0ea19f5e407",
      "The self-store probe intends a solved collection result, not rejection of the historical set literal or global toList spelling. (undefined)",
    ],
    [
      "22e35c2080e3af439f01c14e18844ac7e7ea86e53f6726a9b31c48ffa4c2f733",
      "The self-store probe intends a solved collection result, not rejection of the historical set literal or global toList spelling. (undefined)",
    ],
    [
      "5494ce198db89ba42316bb51eb4135f3e21907d94e5a19f6551c04ac23af99a8",
      "The self-store probe intends a solved collection result, not rejection of the historical set literal or global toList spelling. (undefined)",
    ],
  ],
};
