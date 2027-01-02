// original prefix-sibling-depth, prefix-distinct-width and related inputs; #1310.
const corpus = (() => {
  const wrap = (n, inner) => "{p: ".repeat(n) + inner + "}".repeat(n);
  const families = {
    // Open in a sibling property: every long non-open query must examine all prefixes.
    "prefix-sibling-depth": (n) =>
      `let u: list = []\nlet r = [{opened: u, branch: ${wrap(n, "1")}}] + [{branch: ${wrap(n, "2")}}]\nsay r.length\nexit\n`,
    // Many independently named open descendants; prefix lookup must not scan every unrelated opener.
    "prefix-distinct-width": (n) =>
      `let u: list = []\nlet r = [${"{" + Array.from({ length: n }, (_, i) => `o${i}: u`).join(",") + "}"}] + [${"{" + Array.from({ length: n }, (_, i) => `o${i}: [${i}], q${i}: {v: ${i}}`).join(",") + "}"}]\nsay r.length\nexit\n`,
    // Written empty nested lists force the new walk below all actual value structure.
    "empty-list-depth": (n) =>
      `let u: ${"list[".repeat(n) + "list" + "]".repeat(n)} = []\nlet r = u + ${"[".repeat(n + 1) + "1" + "]".repeat(n + 1)}\nsay r.length\nexit\n`,
    // Repeated reads of moderately deep types exercise the level walk's lifecycle frequency.
    "empty-list-read-width": (n) =>
      `let u: list[list[list[list[list]]]] = []\n${Array.from({ length: n }, (_, i) => `let r${i} = [[[[[${i}]]]]] + u\nsay r${i}.length`).join("\n")}\nexit\n`,
  };
  return { shapes: families };
})();
export const sizes = [24, 48];
export const shapes = corpus.shapes;

export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node growth.mjs 24",
      "<evidence>/1310/64105f339108dec9005bad103b2f942e5bcadeb2/codex-r9/growth-24.jsonl:1 (its result's header)",
    ],
  ],
  sources: 8,
  sha256: "6ade74bbdedd014506c997a7fd0cfa24d1b35ef2e36d9a0348df41ec11a087e8",
};
