// list[integer]-typed-first-inline, list[integer]-typed-first-kept and related fixed cases; #1310.
export const cases = (() => {
  const cases = [];
  for (const [type, seed, bad] of [
    ["list[integer]", "[1]", '["tail"]'],
    ["list[number]", "[1.5]", "[false]"],
    ["list[boolean]", "[true]", "[1]"],
    ["list[integer?]", "[null,1]", "[false]"],
    ["list[integer | string]", "[1]", "[true]"],
    ["list[list[integer]]", "[[1]]", "[[false]]"],
  ])
    for (const side of [false, true])
      for (const kept of [false, true]) {
        const deep = type === "list[list[integer]]",
          u = deep ? "list[list]" : "list";
        const start = `let a: ${type} = ${seed}\nlet u: ${u} = []\n`;
        const inner = side ? "u + a" : "a + u";
        const source =
          start +
          (kept
            ? `let held = ${inner}\nlet result = held + ${bad}`
            : `let result = (${inner}) + ${bad}`) +
          "\nexit\n";
        cases.push({
          name: `${type}-${side ? "open-first" : "typed-first"}-${kept ? "kept" : "inline"}`,
          group: "open-cross",
          source,
        });
      }
  for (const type of ["list[integer]", "list[integer?]", "list[integer | string]"])
    for (const side of [false, true])
      for (const [label, post] of [
        ["read", "say held.length"],
        ["add-null", "held.add(null)"],
        ["add-fit", "held.add(2)"],
        ["assign-nulls", "held = [null]"],
        ["bad-store", "held.add(false)"],
        ["later-null-join", "let next = held + [null]"],
      ]) {
        const start = `let a: ${type} = [1]\nlet n: list[null] = [null]\n`;
        cases.push({
          name: `null-${type}-${side ? "null-first" : "typed-first"}-${label}`,
          group: "null-cross",
          source: start + `let held = ${side ? "n + a" : "a + n"}\n${post}\nexit\n`,
        });
      }
  for (const [name, start, dest] of [
    ["property", "let n: list[null] = [null]\nlet box = {xs: n}\n", "box.xs"],
    ["index", "let rows: list[list[null]] = [[null]]\n", "rows[0]"],
    ["dict", "let rows: dict[string, list[null]] = dict{xs: [null]}\n", 'rows["xs"]'],
  ])
    for (const kind of ["compound", "self", "nested"]) {
      const assign =
        kind === "compound"
          ? `${dest} += [1]`
          : kind === "self"
            ? `${dest} = ${dest} + [1]`
            : `${dest} = (${dest} + [1]) + []`;
      cases.push({
        name: `strict-${name}-${kind}`,
        group: "strict-nested",
        source: start + assign + "\nexit\n",
      });
    }
  return cases.map((c, i) => [c.name ?? c.id ?? String(i), c.source]);
})();
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node cross.mjs",
      "<evidence>/1310/64105f339108dec9005bad103b2f942e5bcadeb2/codex-r9/cross.jsonl:1 (its result's header)",
    ],
  ],
  sources: 69,
  sha256: "d3ddb6ca71ab98912cfc942e4f14495b8dbe95f909bdfa5a9f2df356e1d378d7",
};
