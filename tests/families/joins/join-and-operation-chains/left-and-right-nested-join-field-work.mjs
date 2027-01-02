// original right-fields, left-fields and related inputs; #1310.
export const sizes = [64];
export const shapes = (() => {
  const terms = (k, term) => Array.from({ length: k }, (_, i) => term(i)).join(" + ");
  return {
    // #1310: k joins each holding the next in its right operand, each element's property its own
    "right-fields": (k) =>
      `let xs = ${Array.from({ length: k }).reduce((e, _, i) => `[{p${i}: 1}] + (${e})`, "[{lastValue: 0}]")}\nsay xs.length\nexit\n`,
    // the same along the left operands, and with a read of a variable of objects before each
    "left-fields": (k) =>
      `let xs = [{lastValue: 0}] + ${terms(k, (i) => `[{p${i}: 1}]`)}\nsay xs.length\nexit\n`,
    "right-fields-reads": (k) =>
      `let o = [{q: 1}]\nlet xs = ${Array.from({ length: k }).reduce((e, _, i) => `[{p${i}: 1}] + (o + (${e}))`, "[{lastValue: 0}]")}\nsay xs.length\nexit\n`,
    "left-fields-reads": (k) =>
      `let o = [{q: 1}]\nlet xs = o + ${terms(k, (i) => `[{p${i}: 1}] + o`)}\nsay xs.length\nexit\n`,
    // balanced: joins of joins, each of two
    "balanced-fields": (k) => {
      let parts = Array.from({ length: 2 * k }, (_, i) => `[{p${i}: 1}]`);
      while (parts.length > 1) {
        const next = [];
        for (let i = 0; i < parts.length; i += 2)
          next.push(i + 1 < parts.length ? `(${parts[i]} + ${parts[i + 1]})` : parts[i]);
        parts = next;
      }
      return `let xs = ${parts[0]}\nsay xs.length\nexit\n`;
    },
    // declared unions, alike and overlapping, joined in a run with a truth value at its end
    "overlap-run": (k) =>
      `let a: list[integer | string] = [1]\nlet b: list[integer | boolean] = [1]\nlet s = (a + b) + ${terms(k, (i) => `[${i}]`)} + [true]\nsay s.length\nexit\n`,
    "overlap-right": (k) =>
      `let a: list[integer | string] = [1]\nlet s = ${Array.from({ length: k }).reduce((e, _, i) => `[${i}] + (a + (${e}))`, "[true]")}\nsay s.length\nexit\n`,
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
      "FAMILY=right-fields-reads node growth-r8.mjs <tree> 64",
      "<evidence>/1310/9a9b4382435f5eec49fd995ce5b171b7c2c012d8/tools/queue.sh:26",
    ],
    [
      "FAMILY=left-fields-reads node growth-r8.mjs <tree> 64",
      "<evidence>/1310/9a9b4382435f5eec49fd995ce5b171b7c2c012d8/tools/queue.sh:26",
    ],
    [
      "node growth-r8.mjs <tree> 64",
      "<evidence>/1310/e31779d45c8bc60b3426f1c670403156674312a1/pre-rebase-6d8f874a7/README.md:10",
    ],
  ],
  sources: 14,
  sha256: "37cb7858ac2b2932d61345a09b1256d4722839772067fbc7802488e16654d51c",
};
