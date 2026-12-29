// 5 fixed sweep b2 inputs; #1310.
// all named "0": a source's name is part of its baseline place
export const cases = [
  ...["first", "last", "random"].map(
    (own) => `let box = {${own}: {n: 1}}\nbox.${own}.n = "bad"\nsay "AFTER"\nexit\n`,
  ),
  'let box = {first: {n: 1}}\nbox.first.n = 2\nsay "AFTER"\nexit\n',
  'let box = {last: {n: 1}}\nbox.last.n = hostValue\nsay "AFTER"\nexit\n',
].map((source) => ["0", source]);
export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node sweep-b2.mjs <tree>",
      "<evidence>/1310/9a9b4382435f5eec49fd995ce5b171b7c2c012d8/tools/queue-c2.sh:24",
    ],
  ],
  sources: 5,
  sha256: "9c4b92cf13c786b18385de0d377610de5ee468539c46461e2d9ea3d90d7bc4d6",
};
