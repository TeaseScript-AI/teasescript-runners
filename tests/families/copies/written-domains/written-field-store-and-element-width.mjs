// seven written-field families at 64/128 fields; #1249.
const corpus = (() => {
  const each = (k, f) => Array.from({ length: k }, (_, i) => f(i));
  const typed = (k) =>
    `${each(k, (i) => `let w${i}: integer = ${i}\nlet s${i}: string = "x"`).join("\n")}\n` +
    `let good = {${each(k, (i) => `f${i}: w${i}`).join(", ")}}\nlet bad = {${each(k, (i) => `f${i}: s${i}`).join(", ")}}\n`;
  const other = (k) =>
    `let other = {${each(k, (i) => (i === 0 ? "f0: s0" : `f${i}: w${i}`)).join(", ")}}\n`;
  const reads = (k, read) => each(k, (i) => `say "\${${read}.f${i}}"`).join("\n");
  const copies = (k, copy) => each(k, () => copy).join(", ");
  const shapes = [
    [
      "elements of written fields",
      (k) => `${typed(k)}let xs = [${copies(k, "good")}]\nxs.add(bad)\n${reads(k, "xs[0]")}\nexit`,
    ],
    [
      "stores of written fields",
      (k) =>
        `${typed(k)}let c = good\n${each(k, () => "c = good").join("\n")}\nc = bad\n${reads(k, "c")}\nexit`,
    ],
    [
      "places of written fields",
      (k) =>
        `${typed(k)}${other(k)}${each(k, (i) => `let c${i} = good\nc${i} = other`).join("\n")}\nexit`,
    ],
    [
      "places of written fields, the other first",
      (k) =>
        `${typed(k)}${other(k)}${each(k, (i) => `let c${i} = other\nc${i} = good`).join("\n")}\nexit`,
    ],
    [
      "a list of written fields",
      (k) => `${typed(k)}${other(k)}let xs = [${copies(k, "good")}, other]\nexit`,
    ],
    [
      "a list of written fields, the other first",
      (k) => `${typed(k)}${other(k)}let xs = [other, ${copies(k, "good")}]\nexit`,
    ],
    [
      "a ring fed two objects of k written fields",
      (k) =>
        `${typed(k)}let a0 = good\n${each(k - 1, (i) => `let a${i + 1} = a${i}`).join("\n")}\na0 = a${k - 1}\na${k - 1} = bad\nexit`,
    ],
  ];
  return { shapes: Object.fromEntries(shapes) };
})();
export const sizes = [64, 128];
export const shapes = corpus.shapes;

export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node written-axis.mjs (no command recorded: its run without arguments)",
      "R/astra-m4-i1249-review-r2-evidence/builder/tools/written-axis.mjs",
    ],
  ],
  sources: 14,
  sha256: "c14b5d868ce2f5ddf9102e76af6a053266d228ebe05c2cbba12691bdc5842da9",
};
