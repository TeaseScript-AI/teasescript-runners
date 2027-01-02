// captured witness source input; #1223.
// [name, declared type, default, the lines after], each parsed from hostValue, then loaded from "cache"
const generated = [
  [
    "mixed",
    ": object",
    "{score: 4, meta: {ready: true}, steps: [1], spare: null}",
    "say parcel.score\nsay parcel.meta.ready",
  ],
  ["optional", ": object?", "{score: 4, meta: {ready: true}}", 'say "complete"'],
  [
    "methodnames",
    ": object",
    "{toString: 4, constructor: 5, valueOf: true, __proto__: 6}",
    "say parcel.toString\nsay parcel.constructor",
  ],
  ["list-object", ": list[object]", "[{score: 4}]", "say parcel[0].score"],
  [
    "nested-list",
    ": object",
    "{groups: [{score: 4}], tail: 2}",
    "say parcel.groups[0].score\nsay parcel.tail",
  ],
  ["inferred", "", "{score: 4}", "say parcel.score"],
  ["empty", ": object", "{}", "say parcel.tail"],
].flatMap(([name, type, fallback, tail]) => [
  [
    `${name}-parse`,
    `let parcel${type} = fromJson(hostValue, default: ${fallback}, files: false)\n${tail}\nexit\n`,
  ],
  [`${name}-load`, `let parcel${type} = load("cache", default: ${fallback})\n${tail}\nexit\n`],
]);

export const checks = ["publication"];

// The literal JSON inputs and checkpoint source witness.mjs also compiled.
const captured = [
  [
    "14",
    'let parcel: object = fromJson("{\\"score\\":\\"bad\\",\\"tail\\":18}", default: {score: 4}, files: false)\nsay parcel.score\nsay parcel.tail\nexit\n',
  ],
  [
    "15",
    'let parcel: object = fromJson("{\\"tail\\":18}", default: {score: 4}, files: false)\nsay parcel.score\nsay parcel.tail\nexit\n',
  ],
  [
    "16",
    'let parcel: object = fromJson("[0]", default: {score: 4}, files: false)\nsay parcel.score\nsay parcel.tail\nexit\n',
  ],
  [
    "__reference0",
    'let parcel: object? = fromJson(hostValue, default: {score: 4}, files: false)\nsay "complete"\nexit\n',
  ],
];
export const cases = [...generated, ...captured];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node witness.mjs (no command recorded: its run without arguments)",
      "R/astra-m4-i1223-review-evidence/witness.mjs",
    ],
  ],
  sources: 18,
  sha256: "5a6f863e29fad11c8c5ecfe23473e585294f1bc3d3ddebbd1b1bfbc63ad7388d",
};
