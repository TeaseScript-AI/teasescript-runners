// parameter-0-0, values-0-0 and related fixed cases; #1310.
// [a list's elements, their type with null left out]
const KINDS = [
  ["1", "integer"],
  ["1.5", "number"],
  ['"x"', "string"],
  ["true", "boolean"],
  ["{n: 1}", "object"],
  ["1, null", "integer"],
  ["null, 2.5", "number"],
  ['"x", null', "string"],
];
const generated = (() => {
  const cases = [];
  function add(name, source, replacement, all = false) {
    cases.push({ name, source: source + "\nexit\n", replacement, all });
  }
  for (const [i, [left]] of KINDS.entries())
    for (const [j, [right]] of KINDS.entries()) {
      const a = `[${left}]`,
        b = `[${right}]`;
      add(`parameter-${i}-${j}`, `function f(xs = ${a}) { return xs + ${b} }\nsay f().length`, [
        "xs = ",
        "xs: TYPE = ",
      ]);
      add(`values-${i}-${j}`, `let both = ${a} + ${b}`, ["let both = ", "let both: TYPE = "]);
      add(`right-${i}-${j}`, `let ys = ${b}\nlet both = ${a} + ys`, [
        "let ys = ",
        "let ys: TYPE = ",
      ]);
      add(`compound-${i}-${j}`, `let xs = ${a}\nxs += ${b}`, ["let xs = ", "let xs: TYPE = "]);
      add(`nested-${i}-${j}`, `let xs = [${a}]\nlet both = xs + [${b}]`, [
        "let xs = ",
        "let xs: TYPE = ",
      ]);
    }
  for (const [name, left, right] of [
    ["outer-left-null", "[[1], null]", '[["x"]]'],
    ["outer-right-null", "[[1]]", '[["x"], null]'],
    ["both-levels-null", "[[1, null], null]", '[["x", null], null]'],
    ["deep-middle-null", "[[[1], null]]", '[[["x"]]]'],
    ["deep-outer-null", "[[[1]], null]", '[[["x"]]]'],
    ["deep-every-null", "[[[1, null], null], null]", '[[["x", null], null], null]'],
    ["external-number", "[1, hostValue / 2]", '["x"]'],
    ["external-number-right", '["x"]', "[1, hostValue / 2]"],
    ["external-number-null", "[1, null, hostValue / 2]", '["x"]'],
    ["external-number-nested", "[[1, hostValue / 2]]", '[["x"]]'],
  ]) {
    add(name, `let xs = ${left}\nlet both = xs + ${right}`, ["let xs = ", "let xs: TYPE = "], true);
    add(
      name + "-values",
      `let both = ${left} + ${right}`,
      ["let both = ", "let both: TYPE = "],
      true,
    );
    add(
      name + "-param",
      `function f(xs = ${left}) { return xs + ${right} }\nsay f().length`,
      ["xs = ", "xs: TYPE = "],
      true,
    );
    add(
      name + "-compound",
      `let xs = ${left}\nxs += ${right}`,
      ["let xs = ", "let xs: TYPE = "],
      true,
    );
  }
  for (const [name, body] of [
    ["written-null", 'let xs: list[integer?] = [1]\nlet both = xs + ["x"]'],
    ["written-outer-null", 'let xs: list[list[integer]?] = [[1]]\nlet both = xs + [["x"]]'],
    ["written-both-null", 'let xs: list[list[integer?]?] = [[1]]\nlet both = xs + [["x"]]'],
    [
      "written-copied-null",
      'let source: list[integer?] = [1]\nlet xs = source\nlet both = xs + ["x"]',
    ],
    ["later-null", 'let xs = [1]\nlet both = xs + ["x"] + [null]'],
    ["earlier-null", 'let xs = [1]\nlet both = [null] + xs + ["x"]'],
    ["intervening-null", 'let xs = [1]\nlet both = xs + [null] + ["x"]'],
    ["later-third-type", 'let xs = [1]\nlet both = xs + ["x"] + [true]'],
    ["right-tree-later-null", 'let xs = [1]\nlet both = xs + (["x"] + [null])'],
    ["written-null-first-right", 'let ys: list[string?] = ["x"]\nlet both = [1] + ys'],
    ["nullable-whole-list", 'let xs = [1]\nxs = null\nlet both = xs + ["x"]'],
  ]) {
    const binding = name === "written-null-first-right" ? "ys" : "xs";
    add(name, body, [new RegExp(`(let ${binding})(?:: [^=\\n]+)? = `), `$1: TYPE = `], true);
  }
  return cases.map((c, i) => [c.name ?? c.id ?? String(i), c.source]);
})();
export const checks = ["publication", "stops"];

// The pasted forms the recorded runs compiled, each original's suggested fix pasted in as the compiler of its tree
// wrote it: from their results (`paste/paste.out`) and those of the same driver's two later runs on 64105f339
// (`pre-rebase-a0ee092f3/` and `run/`).
const captured = [
  // the pairs whose element types, null left out, differ, integer and number aside: each form with the list typed as
  // their union, with null where either list holds it
  ...KINDS.flatMap(([left, leftType], i) =>
    KINDS.flatMap(([right, rightType], j) => {
      const numeric = [leftType, rightType].every(
        (type) => type === "integer" || type === "number",
      );
      if (leftType === rightType || numeric) return [];
      const union = `list[${leftType} | ${rightType}${`${left}, ${right}`.includes("null") ? " | null" : ""}]`;
      const [a, b] = [`[${left}]`, `[${right}]`];
      return [
        ["parameter", `function f(xs: ${union} = ${a}) { return xs + ${b} }\nsay f().length`],
        ["values", `let both: ${union} = ${a} + ${b}`],
        ["right", `let ys: ${union} = ${b}\nlet both = ${a} + ys`],
        ["compound", `let xs: ${union} = ${a}\nxs += ${b}`],
        ["nested", `let xs: list[${union}] = [${a}]\nlet both = xs + [${b}]`],
      ].map(([form, body]) => [`${form}-${i}-${j}/pasted`, `${body}\nexit\n`]);
    }),
  ),
  [
    "outer-left-null/pasted",
    'let xs: list[list[integer | string]?] = [[1], null]\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "outer-left-null-values/pasted",
    'let both: list[list[integer | string]?] = [[1], null] + [["x"]]\nexit\n',
  ],
  [
    "outer-left-null-param/pasted",
    'function f(xs: list[list[integer | string]?] = [[1], null]) { return xs + [["x"]] }\nsay f().length\nexit\n',
  ],
  [
    "outer-left-null-compound/pasted",
    'let xs: list[list[integer | string]?] = [[1], null]\nxs += [["x"]]\nexit\n',
  ],
  [
    "outer-right-null/pasted",
    'let xs: list[list[integer | string]?] = [[1]]\nlet both = xs + [["x"], null]\nexit\n',
  ],
  [
    "outer-right-null-values/pasted",
    'let both: list[list[integer | string]?] = [[1]] + [["x"], null]\nexit\n',
  ],
  [
    "outer-right-null-param/pasted",
    'function f(xs: list[list[integer | string]?] = [[1]]) { return xs + [["x"], null] }\nsay f().length\nexit\n',
  ],
  [
    "outer-right-null-compound/pasted",
    'let xs: list[list[integer | string]?] = [[1]]\nxs += [["x"], null]\nexit\n',
  ],
  [
    "both-levels-null/pasted",
    'let xs: list[list[integer | string | null]?] = [[1, null], null]\nlet both = xs + [["x", null], null]\nexit\n',
  ],
  [
    "both-levels-null-values/pasted",
    'let both: list[list[integer | string | null]?] = [[1, null], null] + [["x", null], null]\nexit\n',
  ],
  [
    "both-levels-null-param/pasted",
    'function f(xs: list[list[integer | string | null]?] = [[1, null], null]) { return xs + [["x", null], null] }\nsay f().length\nexit\n',
  ],
  [
    "both-levels-null-compound/pasted",
    'let xs: list[list[integer | string | null]?] = [[1, null], null]\nxs += [["x", null], null]\nexit\n',
  ],
  [
    "deep-middle-null/pasted",
    'let xs: list[list[list[integer | string]?]] = [[[1], null]]\nlet both = xs + [[["x"]]]\nexit\n',
  ],
  [
    "deep-middle-null-values/pasted",
    'let both: list[list[list[integer | string]?]] = [[[1], null]] + [[["x"]]]\nexit\n',
  ],
  [
    "deep-middle-null-param/pasted",
    'function f(xs: list[list[list[integer | string]?]] = [[[1], null]]) { return xs + [[["x"]]] }\nsay f().length\nexit\n',
  ],
  [
    "deep-middle-null-compound/pasted",
    'let xs: list[list[list[integer | string]?]] = [[[1], null]]\nxs += [[["x"]]]\nexit\n',
  ],
  [
    "deep-outer-null/pasted",
    'let xs: list[list[list[integer | string]]?] = [[[1]], null]\nlet both = xs + [[["x"]]]\nexit\n',
  ],
  [
    "deep-outer-null-values/pasted",
    'let both: list[list[list[integer | string]]?] = [[[1]], null] + [[["x"]]]\nexit\n',
  ],
  [
    "deep-outer-null-param/pasted",
    'function f(xs: list[list[list[integer | string]]?] = [[[1]], null]) { return xs + [[["x"]]] }\nsay f().length\nexit\n',
  ],
  [
    "deep-outer-null-compound/pasted",
    'let xs: list[list[list[integer | string]]?] = [[[1]], null]\nxs += [[["x"]]]\nexit\n',
  ],
  [
    "deep-every-null/pasted",
    'let xs: list[list[list[integer | string | null]?]?] = [[[1, null], null], null]\nlet both = xs + [[["x", null], null], null]\nexit\n',
  ],
  [
    "deep-every-null-values/pasted",
    'let both: list[list[list[integer | string | null]?]?] = [[[1, null], null], null] + [[["x", null], null], null]\nexit\n',
  ],
  [
    "deep-every-null-param/pasted",
    'function f(xs: list[list[list[integer | string | null]?]?] = [[[1, null], null], null]) { return xs + [[["x", null], null], null] }\nsay f().length\nexit\n',
  ],
  [
    "deep-every-null-compound/pasted",
    'let xs: list[list[list[integer | string | null]?]?] = [[[1, null], null], null]\nxs += [[["x", null], null], null]\nexit\n',
  ],
  [
    "external-number/pasted",
    'let xs: list[number | duration | calendarDuration | angle | string] = [1, hostValue / 2]\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "external-number-values/pasted",
    'let both: list[number | string | duration | calendarDuration | angle] = [1, hostValue / 2] + ["x"]\nexit\n',
  ],
  [
    "external-number-param/pasted",
    'function f(xs: list[number | duration | calendarDuration | angle | string] = [1, hostValue / 2]) { return xs + ["x"] }\nsay f().length\nexit\n',
  ],
  [
    "external-number-compound/pasted",
    'let xs: list[number | string] = [1, hostValue / 2]\nxs += ["x"]\nexit\n',
  ],
  [
    "external-number-right/pasted",
    'let xs: list[string | number] = ["x"]\nlet both = xs + [1, hostValue / 2]\nexit\n',
  ],
  [
    "external-number-right-values/pasted",
    'let both: list[string | number] = ["x"] + [1, hostValue / 2]\nexit\n',
  ],
  [
    "external-number-right-param/pasted",
    'function f(xs: list[string | number] = ["x"]) { return xs + [1, hostValue / 2] }\nsay f().length\nexit\n',
  ],
  [
    "external-number-right-compound/pasted",
    'let xs: list[string | number] = ["x"]\nxs += [1, hostValue / 2]\nexit\n',
  ],
  [
    "external-number-null/pasted",
    'let xs: list[number | duration | calendarDuration | angle | string | null] = [1, null, hostValue / 2]\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "external-number-null-values/pasted",
    'let both: list[number | string | duration | calendarDuration | angle | null] = [1, null, hostValue / 2] + ["x"]\nexit\n',
  ],
  [
    "external-number-null-param/pasted",
    'function f(xs: list[number | duration | calendarDuration | angle | string | null] = [1, null, hostValue / 2]) { return xs + ["x"] }\nsay f().length\nexit\n',
  ],
  [
    "external-number-null-compound/pasted",
    'let xs: list[number | string | null] = [1, null, hostValue / 2]\nxs += ["x"]\nexit\n',
  ],
  [
    "external-number-nested/pasted",
    'let xs: list[list[number | duration | calendarDuration | angle | string]] = [[1, hostValue / 2]]\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "external-number-nested-values/pasted",
    'let both: list[list[number | string | duration | calendarDuration | angle]] = [[1, hostValue / 2]] + [["x"]]\nexit\n',
  ],
  [
    "external-number-nested-param/pasted",
    'function f(xs: list[list[number | duration | calendarDuration | angle | string]] = [[1, hostValue / 2]]) { return xs + [["x"]] }\nsay f().length\nexit\n',
  ],
  [
    "external-number-nested-compound/pasted",
    'let xs: list[list[number | string]] = [[1, hostValue / 2]]\nxs += [["x"]]\nexit\n',
  ],
  [
    "written-null/pasted",
    'let xs: list[integer | string | null] = [1]\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-outer-null/pasted",
    'let xs: list[list[integer | string]?] = [[1]]\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "written-both-null/pasted",
    'let xs: list[list[integer | string | null]?] = [[1]]\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "written-copied-null/pasted",
    'let source: list[integer?] = [1]\nlet xs: list[integer | string | null] = source\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "later-null/pasted",
    'let xs: list[integer | string | null] = [1]\nlet both = xs + ["x"] + [null]\nexit\n',
  ],
  [
    "earlier-null/pasted",
    'let xs: list[integer | string | null] = [1]\nlet both = [null] + xs + ["x"]\nexit\n',
  ],
  [
    "intervening-null/pasted",
    'let xs: list[integer | string | null] = [1]\nlet both = xs + [null] + ["x"]\nexit\n',
  ],
  [
    "later-third-type/pasted",
    'let xs: list[integer | string | boolean] = [1]\nlet both = xs + ["x"] + [true]\nexit\n',
  ],
  [
    "right-tree-later-null/pasted",
    'let xs: list[integer | string | null] = [1]\nlet both = xs + (["x"] + [null])\nexit\n',
  ],
  [
    "written-null-first-right/pasted",
    'let ys: list[integer | string | null] = ["x"]\nlet both = [1] + ys\nexit\n',
  ],
];
export const cases = [...generated, ...captured];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node paste.mjs <tree>",
      "<evidence>/1310/9a9b4382435f5eec49fd995ce5b171b7c2c012d8/tools/queue-r3.sh:28",
    ],
  ],
  sources: 631,
  sha256: "78b72aa062e2a12fb438eda7900e4773cd4c0402291a22b79a852c967038a17b",
};
