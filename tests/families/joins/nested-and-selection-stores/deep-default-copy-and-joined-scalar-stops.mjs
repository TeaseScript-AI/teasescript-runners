// #1310: default stops over deep copies, deep field copies and a joined scalar, the own value first or last, at k = 16,
// 32 and 64.
const typed = (k) => `let typed: ${"list[".repeat(k)}integer${"]".repeat(k)} = []`;
const lines = (...parts) => [...parts, 'say "DONE"', "exit", ""].join("\n");
export const cases = [16, 32, 64]
  .flatMap((k) =>
    ["first", "last"].flatMap((key) => [
      lines(
        typed(k),
        `let box = {${key}: {xs: typed}}`,
        ...Array(k).fill(`box.${key}.xs = typed`),
        `box.${key}.xs = "bad"`,
      ),
      lines(
        typed(k),
        `let box = {${key}: {xs: typed, n: 1}}`,
        ...Array(k).fill(`box.${key} = {xs: typed, n: 1}`),
        `box.${key}.n = "bad"`,
      ),
      lines(
        "let w: list[integer] = [1]",
        `let box = {${key}: {xs: ${Array(k).fill("w").join(" + ")}}}`,
        `box.${key}.xs[0] = "bad"`,
      ),
    ]),
  )
  .map((source, i) => [`52-r6/${i + 1}`, source]);

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'SX_HEAVY_MEM=4G sx-queue add --name "i1272r6-r10" --dir $W/r10check -- bash -c "cd $W/r10check && timeout 90m node stops.mjs r6 > stops.log 2>&1; timeout 30m node default-stops.mjs r6 > default-stops.log 2>&1; timeout 30m node repro.mjs > repro.log 2>&1; echo done > done.txt"',
      "<evidence>/1310/9a9b4382435f5eec49fd995ce5b171b7c2c012d8/tools/queue-r6.sh:35",
    ],
    [
      'SX_HEAVY_MEM=4G sx-queue add --name "i1272r6-r10" --dir $W/r10check -- bash -c "cd $W/r10check && timeout 90m node stops.mjs r6 > stops.log 2>&1; timeout 30m node default-stops.mjs r6 > default-stops.log 2>&1; timeout 30m node repro.mjs > repro.log 2>&1; echo done > done.txt"',
      "<evidence>/1310/9a9b4382435f5eec49fd995ce5b171b7c2c012d8/tools/queue-r7.sh:35",
    ],
    [
      'SX_HEAVY_MEM=4G sx-queue add --name "i1272r6-r10" --dir $W/r10check -- bash -c "cd $W/r10check && timeout 90m node stops.mjs r6 > stops.log 2>&1; timeout 30m node default-stops.mjs r6 > default-stops.log 2>&1; timeout 30m node repro.mjs > repro.log 2>&1; echo done > done.txt"',
      "<evidence>/1310/9a9b4382435f5eec49fd995ce5b171b7c2c012d8/tools/queue-r9.sh:35",
    ],
  ],
  sources: 18,
  sha256: "7a89eb8b9b1dde277b05f52dd797a7f8f66ebea687a558f5d667f2679ffba0dc",
};
