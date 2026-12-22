// #1240: its work programs (stores, index, list and object methods, unit, member, plus) at 64 and 128 (`work.mjs`, run
// by `work-run.py`).
const KEYS = ["first", "last", "random"];
// [first lines, the body's line i of n]
const RECIPES = [
  ["let a = {first: 1, last: 2, random: 3}", (i) => `a.${KEYS[i % 3]} = ${i}`],
  ['let a = {name: "hall"}', () => 'say a["name"]'],
  [(n) => `let a = [${Array.from({ length: n }, (_, i) => i).join(", ")}]`, () => "a.removeAt(0)"],
  ["let a = {n: 1}", () => 'a.removeAt("x")'],
  ["", (i) => `let p${i}: duration = ${i} + 1`],
  [
    'let t = "x"\nlet d = dict{a: 1}',
    (i) => ["say t.size", "say d.collar", "say t.trim", "d.add(2)"][i % 4],
  ],
  ['let a = ["A"]', () => 'say a + "B"'],
];
// each recipe at 64 and 128 lines, in the recorded order (by name)
export const cases = RECIPES.flatMap(([head, line], r) =>
  [64, 128].map((n, s) => {
    const first = typeof head === "function" ? head(n) : head;
    const body = Array.from({ length: n }, (_, i) => line(i));
    return [`071-${2 * r + s}-1`, [...(first ? [first] : []), ...body, "exit", ""].join("\n")];
  }),
).sort(([a], [b]) => (a < b ? -1 : 1));

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'SX_HEAVY_MEM=2G SX_HEAVY_SWAP=0 sx-queue add --name astra-i1240-work-$family-$order-$size --dir "$ROOT" -- timeout 180m bash job.sh python3 work-run.py "$family" "$order" "$size"',
      "R/astra-m4-i1240-review/growth-submit.sh:7",
    ],
  ],
  sources: 14,
  sha256: "681f6d8d4e2f42db9655fbb0c45a25f66c3d232a69bd275e6f4b946830e13aa1",
};
