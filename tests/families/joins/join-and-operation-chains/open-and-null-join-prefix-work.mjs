// original open-right-fields, open-empty-run and related inputs; #1310.
export const sizes = [64];
export const shapes = (() => {
  const terms = (k, term) => Array.from({ length: k }, (_, i) => term(i)).join(" + ");
  const nest = (k, wrap, end) => Array.from({ length: k }).reduce((e, _, i) => wrap(e, i), end);
  return {
    // an open operand in each right operand, each element's property its own (the prefix check on every path)
    "open-right-fields": (k) =>
      `let u: list = [1]\nlet xs = ${nest(k, (e, i) => `[{p${i}: 1}] + (u + (${e}))`, "[{lastValue: 0}]")}\nsay xs.length\nexit\n`,
    // a run beside an empty \`list[list]\` (the level walk at each read), text and whole numbers alternating
    "open-empty-run": (k) =>
      `let d: list[list] = []\nlet xs = [[0]] + ${terms(k, (i) => (i % 2 ? `[["t${i}"]] + d` : `[[${i}]] + d`))}\nsay xs.length\nexit\n`,
    // a run with a null-only operand beside whole numbers
    "null-run": (k) =>
      `let n: list[null] = [null]\nlet xs = [0] + ${terms(k, (i) => `[${i}] + n`)}\nsay xs.length\nexit\n`,
    // the same nested in right operands, two levels
    "null-right-nested": (k) =>
      `let n: list[list[null]] = [[null]]\nlet xs = ${nest(k, (e, i) => `[[${i}]] + (n + (${e}))`, "[[0]]")}\nsay xs.length\nexit\n`,
    // k written lists joined into one variable, then another integer list (each written operand asked whatever came
    // first)
    "written-run": (k) =>
      `${Array.from({ length: k }, (_, i) => `let a${i}: list[integer] = [${i}]`).join("\n")}\nlet held = ${terms(k, (i) => `a${i}`)}\nlet r = held + [1]\nsay r.length\nexit\n`,
    // the same with an open operand last and a null-only one first
    "written-run-open-null": (k) =>
      `let n: list[null] = [null]\nlet u: list = [1]\n${Array.from({ length: k }, (_, i) => `let a${i}: list[integer] = [${i}]`).join("\n")}\nlet held = n + ${terms(k, (i) => `a${i}`)} + u\nheld.add("t")\nsay held.length\nexit\n`,
    "written-call-run": (k) =>
      `${Array.from({ length: k }, (_, i) => `function f${i}: list[integer] {\n  return [${i}]\n}`).join("\n")}\nlet held = ${terms(k, (i) => `f${i}()`)}\nheld.add(1)\nsay held.length\nexit\n`,
    // k variables each holding a join with an open operand, each read once (#earliestDecider's open copy)
    "open-kept": (k) =>
      `let u: list = [1]\n${Array.from({ length: k }, (_, i) => `let h${i} = [${i}] + u\nlet r${i} = h${i} + ["t"]`).join("\n")}\nexit\n`,
  };
})();
export const checks = ["publication"];

// each shape at 128, as the original run recorded it
export const cases = Object.values(shapes).map((make, i) => [
  `original/${i + 1}/original-${2 * (i + 1)}`,
  make(128),
]);

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node growth-r3.mjs <tree> 64",
      "<evidence>/1310/9a9b4382435f5eec49fd995ce5b171b7c2c012d8/tools/queue-r5.sh:32",
    ],
  ],
  sources: 16,
  sha256: "ea754e50f3f177c42ca508559d0d46a6ec9edfafb02e8e3a9b69fc88f14da736",
};
