// The closing bench's complete list and scalar programs at the retained family and size arguments, one recorded run
// (the two modules #1427 cut from it, merged).

// the bench's program for a family at n
function program(family, n) {
  const listDecl = (count) =>
    Array.from({ length: count }, (_, i) => `let a${i}: list[integer] | list[number] = [1]`).join(
      "\n",
    );
  const scalarDecl = (count) =>
    Array.from({ length: count }, (_, i) => `let a${i}: integer | number = 1`).join("\n");
  const nested = (n) =>
    "let a = [" +
    Array(Math.max(1, n - 1))
      .fill("[1]")
      .join(",") +
    "].get(0, default: [2])";
  if (family === "distinct" || family === "repeat")
    return (
      (family === "distinct" ? listDecl(n) : listDecl(1)) +
      "\nlet r = " +
      Array.from({ length: n }, (_, i) => `a${family === "distinct" ? i : 0}`).join(" + ") +
      "\nexit"
    );
  if (family === "bad-string" || family === "bad-min")
    return (
      scalarDecl(n) +
      "\nlet r = " +
      (family === "bad-string" ? "toString" : "min") +
      "(" +
      Array.from({ length: n }, (_, i) => `a${i}`).join(",") +
      (family === "bad-min" ? ", default: 1" : "") +
      ")\nexit"
    );
  if (family === "cap-pair") return nested(n) + "\nlet r = a + a\nexit";
  if (family === "wide" || family === "wide-pair")
    return nested(n) + "\nlet r = toString(a" + (family === "wide-pair" ? ",a" : "") + ")\nexit";
  if (family === "fold")
    return "let a: integer | number = 1\nlet r = min(" + Array(n).fill("a").join(",") + ")\nexit";
  // feedback-literal
  return "let xs = [1]\n" + Array(n).fill("xs = xs + []").join("\n") + "\nexit";
}

// the list declarations, then the scalar declarations
export const cases = [
  ["cap-pair", [31, 32]],
  ["distinct", [8, 11, 12, 15, 16]],
  ["feedback-literal", [16, 18, 20]],
  ["repeat", [2, 8, 16]],
  ["wide", [256, 257]],
  ["wide-pair", [31, 32, 256]],
  ["bad-min", [16, 17, 18, 19, 20]],
  ["bad-string", [12, 18, 21, 22, 23]],
  ["fold", [256, 1024]],
].flatMap(([family, sizes]) => sizes.map((n) => [`${family}@${n}`, program(family, n)]));
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostFlag", "hostText", "hostList", "hostDict"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node bench.mjs bad-min 16", "R/pr-3a-closing-check-files/measurements.jsonl:1"],
    ["node bench.mjs bad-min 17", "R/pr-3a-closing-check-files/measurements.jsonl:2"],
    ["node bench.mjs bad-min 18", "R/pr-3a-closing-check-files/measurements.jsonl:3"],
    ["node bench.mjs bad-min 19", "R/pr-3a-closing-check-files/measurements.jsonl:4"],
    ["node bench.mjs bad-min 20", "R/pr-3a-closing-check-files/measurements.jsonl:5"],
    ["node bench.mjs bad-string 12", "R/pr-3a-closing-check-files/measurements.jsonl:34"],
    ["node bench.mjs bad-string 18", "R/pr-3a-closing-check-files/measurements.jsonl:18"],
    ["node bench.mjs bad-string 21", "R/pr-3a-closing-check-files/measurements.jsonl:13"],
    ["node bench.mjs bad-string 22", "R/pr-3a-closing-check-files/measurements.jsonl:14"],
    ["node bench.mjs bad-string 23", "R/pr-3a-closing-check-files/measurements.jsonl:16"],
    ["node bench.mjs cap-pair 31", "R/pr-3a-closing-check-files/measurements.jsonl:35"],
    ["node bench.mjs cap-pair 32", "R/pr-3a-closing-check-files/measurements.jsonl:36"],
    ["node bench.mjs distinct 8", "R/pr-3a-closing-check-files/measurements.jsonl:33"],
    ["node bench.mjs distinct 11", "R/pr-3a-closing-check-files/measurements.jsonl:20"],
    ["node bench.mjs distinct 12", "R/pr-3a-closing-check-files/measurements.jsonl:17"],
    ["node bench.mjs distinct 15", "R/pr-3a-closing-check-files/measurements.jsonl:11"],
    ["node bench.mjs distinct 16", "R/pr-3a-closing-check-files/measurements.jsonl:12"],
    ["node bench.mjs feedback-literal 16", "R/pr-3a-closing-check-files/measurements.jsonl:19"],
    ["node bench.mjs feedback-literal 18", "R/pr-3a-closing-check-files/measurements.jsonl:21"],
    ["node bench.mjs feedback-literal 20", "R/pr-3a-closing-check-files/measurements.jsonl:22"],
    ["node bench.mjs fold 256", "R/pr-3a-closing-check-files/measurements.jsonl:31"],
    ["node bench.mjs fold 1024", "R/pr-3a-closing-check-files/measurements.jsonl:32"],
    ["node bench.mjs repeat 2", "R/pr-3a-closing-check-files/measurements.jsonl:28"],
    ["node bench.mjs repeat 8", "R/pr-3a-closing-check-files/measurements.jsonl:29"],
    ["node bench.mjs repeat 16", "R/pr-3a-closing-check-files/measurements.jsonl:30"],
    ["node bench.mjs wide 256", "R/pr-3a-closing-check-files/measurements.jsonl:23"],
    ["node bench.mjs wide 257", "R/pr-3a-closing-check-files/measurements.jsonl:24"],
    ["node bench.mjs wide-pair 31", "R/pr-3a-closing-check-files/measurements.jsonl:25"],
    ["node bench.mjs wide-pair 32", "R/pr-3a-closing-check-files/measurements.jsonl:26"],
    ["node bench.mjs wide-pair 256", "R/pr-3a-closing-check-files/measurements.jsonl:27"],
  ],
  sources: 30,
  sha256: "2d8cf025ac8fe8c895a5d883e34dfa6fb6ca7a988e36317aa776abadec69b5ac",
};
