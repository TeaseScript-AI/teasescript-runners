// #1310: null-first and typed-first joins of list[null] and list[integer] aliases.
export const cases = [
  [
    "null-controls-j0-input1",
    "let nils: list[null] = [null]\nlet ints: list[integer] = [1]\nlet held = nils + ints\nheld.add(null)\nsay held.length\nexit\n",
  ],
  [
    "null-controls-j0-input2",
    "let nils: list[null] = [null]\nlet ints: list[integer] = [1]\nlet held = ints + nils\nheld.add(null)\nsay held.length\nexit\n",
  ],
];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node null-controls.mjs",
      "<evidence>/1310/64105f339108dec9005bad103b2f942e5bcadeb2/codex-r9/null-controls.jsonl:1",
    ],
  ],
  sources: 2,
  sha256: "031382397ef79137ee2d861b64364e9fb686e838c28e1e595099ad2e7ccaf0b5",
};
