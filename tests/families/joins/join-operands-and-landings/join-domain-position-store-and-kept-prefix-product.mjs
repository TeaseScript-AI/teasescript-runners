// join domains, positions, stores and kept prefixes; #1310.
export const cases = (() => {
  const DOMAINS = [
    ["concrete", 1, "let d = [1]\n"],
    ["open", 1, "let d: list = [1]\n"],
    ["null-only", 1, "let d: list[null] = [null]\n"],
    ["nullable-written", 1, "let d: list[integer?] = [1]\n"],
    ["written-union", 1, "let d: list[integer | string] = [1]\n"],
    ["two-concrete", 2, "let d = [[1]]\n"],
    ["two-open", 2, "let d: list[list] = [[1]]\n"],
    ["two-open-empty", 2, "let d: list[list] = []\n"],
    ["two-null-only", 2, "let d: list[list[null]] = [[null]]\n"],
    ["two-written-union", 2, "let d: list[list[integer | string]] = [[1]]\n"],
  ];
  const TYPES = {
    open: "list",
    "null-only": "list[null]",
    "nullable-written": "list[integer?]",
    "written-union": "list[integer | string]",
    "two-open": "list[list]",
    "two-open-empty": "list[list]",
    "two-null-only": "list[list[null]]",
    "two-written-union": "list[list[integer | string]]",
  };
  const forms = (domain) => {
    const out = [
      ["binding", "", "d"],
      ["copy", "let c = d\n", "c"],
    ];
    if (TYPES[domain] !== undefined)
      out.push(["written-call", `function make: ${TYPES[domain]} {\n  return d\n}\n`, "make()"]);
    out.push(["inferred-call", "function make {\n  return d\n}\n", "make()"]);
    return out;
  };
  const wrap = (depth, element) => "[".repeat(depth) + element + "]".repeat(depth);
  const NEIGHBOURS = { I: "2", S: '"tail"', N: "null" };
  const cases = [];
  for (const [domain, depth, declaration] of DOMAINS)
    for (const [form, extra, d] of forms(domain)) {
      const start = `let w: ${"list[".repeat(depth)}integer${"]".repeat(depth)} = ${wrap(depth, "7")}\n${declaration}${extra}`;
      const n = {
        ...Object.fromEntries(Object.entries(NEIGHBOURS).map(([k, v]) => [k, wrap(depth, v)])),
        W: "w",
      };
      for (const [x, X] of Object.entries(n)) {
        cases.push({
          domain,
          form,
          position: "left",
          x,
          inline: `${start}let result = ${d} + ${X}\nsay result.length\nexit\n`,
        });
        cases.push({
          domain,
          form,
          position: "right",
          x,
          inline: `${start}let result = ${X} + ${d}\nsay result.length\nexit\n`,
        });
        // (a later store into a variable holding the join)
        for (const [e, E] of Object.entries(NEIGHBOURS))
          for (const [position, inner] of [
            ["store-left", `${d} + ${X}`],
            ["store-right", `${X} + ${d}`],
          ])
            cases.push({
              domain,
              form,
              position,
              x,
              e,
              inline: `${start}let held = ${inner}\nheld.add(${wrap(depth - 1, E)})\nsay held.length\nexit\n`,
            });
        for (const [y, Y] of Object.entries(n))
          for (const [position, inner, outer] of [
            ["nested-left-of-left", `${d} + ${X}`, (j) => `${j} + ${Y}`],
            ["nested-right-of-left", `${X} + ${d}`, (j) => `${j} + ${Y}`],
            ["nested-left-of-right", `${d} + ${X}`, (j) => `${Y} + ${j}`],
            ["nested-right-of-right", `${X} + ${d}`, (j) => `${Y} + ${j}`],
          ])
            cases.push({
              domain,
              form,
              position,
              x,
              y,
              inline: `${start}let result = ${outer(`(${inner})`)}\nsay result.length\nexit\n`,
              kept: `${start}let held = ${inner}\nlet result = ${outer("held")}\nsay result.length\nexit\n`,
            });
      }
    }
  cases.push({
    domain: "null-only",
    form: "strict",
    position: "landing",
    inline:
      "let d: list[null] = [null]\nlet result: list[integer] = [1] + d\nsay result.length\nexit\n",
  });
  cases.push({
    domain: "null-only",
    form: "strict",
    position: "compound",
    inline: "let d: list[null] = [null]\nd += [1]\nsay d.length\nexit\n",
  });
  cases.push({
    domain: "open",
    form: "strict",
    position: "landing",
    inline:
      'let d: list = [1]\nlet result: list[integer] = d + ["tail"]\nsay result.length\nexit\n',
  });
  for (const [position, inline] of [
    ["assigned-left", "let d: list[null] = [null]\nd = d + [1]\nsay d.length\nexit\n"],
    ["assigned-right", "let d: list[null] = [null]\nd = [1] + d\nsay d.length\nexit\n"],
    [
      "landing-null",
      "let d: list[null] = [null]\nlet result: list[null] = d + [1]\nsay result.length\nexit\n",
    ],
    [
      "compound-into-strict",
      "let d: list[null] = [null]\nlet xs: list[integer] = [1]\nxs += d\nsay xs.length\nexit\n",
    ],
    [
      "compound-nullable",
      "let d: list[null] = [null]\nlet xs: list[integer?] = [1]\nxs += d\nsay xs.length\nexit\n",
    ],
    [
      "compound-inferred",
      "let d: list[null] = [null]\nlet xs = [1]\nxs += d\nsay xs.length\nexit\n",
    ],
    ["two-compound", "let d: list[list[null]] = [[null]]\nd += [[1]]\nsay d.length\nexit\n"],
  ])
    cases.push({ domain: "null-only", form: "strict", position, inline });
  for (const [position, inline] of [
    ["compound", 'let d: list = [1]\nd += ["tail"]\nsay d.length\nexit\n'],
    [
      "compound-into-strict",
      "let d: list = [1]\nlet xs: list[integer] = [1]\nxs += d\nsay xs.length\nexit\n",
    ],
  ])
    cases.push({ domain: "open", form: "strict", position, inline });
  return cases.flatMap((c, i) =>
    ["inline", "kept"]
      .filter((key) => typeof c[key] === "string")
      .map((key) => [(c.name ?? i) + "/" + key, c[key]]),
  );
})();
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node family.mjs <out> <tree>",
      "<evidence>/1310/9a9b4382435f5eec49fd995ce5b171b7c2c012d8/tools/queue-c2.sh:20",
    ],
  ],
  sources: 6092,
  sha256: "d984d4e51bb3876ef6f06f5bcd6a8258101b7e7080dca60fe3ce2083494a9630",
};
