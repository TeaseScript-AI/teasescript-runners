// kinds-0-depth-0, kinds-0-depth-1 and related fixed cases; #1310.
// [a scalar, its type]
const SCALARS = [
  ["1", "integer"],
  ["1.5", "number"],
  ['"x"', "string"],
  ["true", "boolean"],
  ["1 s", "duration"],
  ["1 calendar day", "calendarDuration"],
  ["90 deg", "angle"],
  ['toDate("2026-10-04")', "date"],
  ['toTime("14:30")', "time"],
  ['toDateTime("2026-10-04T18:00")', "datetime"],
  ['toAbsoluteDateTime("2026-10-04T12:30:00Z")', "absoluteDateTime"],
  ["{n: 1}", "object"],
];
const generated = (() => {
  const cases = [];
  function add(name, body, where, whole = null, all = true) {
    cases.push({ name, source: body + "\nexit\n", where, whole, all });
  }
  for (const [i, [element]] of SCALARS.entries()) {
    const other = i === 2 ? "1" : '"x"';
    for (const depth of [0, 1, 2]) {
      const nest = (x) => "[".repeat(depth + 1) + x + "]".repeat(depth + 1);
      add(
        `kinds-${i}-depth-${depth}`,
        `let xs = ${nest(element)}\nlet both = xs + ${nest(other)}`,
        ["let xs = ", "let xs: TYPE = "],
        nest(element + ", " + other),
        depth === 0,
      );
    }
  }
  for (const [name, left, right] of [
    ["dict-elements", '[dict{"n": 1}]', '[dict{"n": "x"}]'],
    ["set-elements", "[set[1]]", '[set["x"]]'],
    ["dict-scalar", '[dict{"n": 1}]', '["x"]'],
    ["set-scalar", "[set[1]]", '["x"]'],
    ["dict-set", '[dict{"n": 1}]', "[set[1]]"],
    ["list-scalar", "[[1]]", '["x"]'],
    ["scalar-list", '["x"]', "[[1]]"],
    ["nullable-set", "[set[1, null], null]", '[set["x"]]'],
    ["dict-list", '[dict{"n": [1]}]', '[dict{"n": ["x"]}]'],
    ["deep-objects", "[[{n: {a: [1]}}]]", '[[{n: {a: ["x"]}}]]'],
    ["external-nested-number", "[[[1, hostValue / 2], null], null]", '[[["x"]]]'],
    ["external-nested-plain", "[[1, hostValue], null]", '[["x"]]'],
    ["external-nested-string", "[[1, toString(hostValue)], null]", '[["x"]]'],
    ["external-only-tail", "[1]", '["x"] + [hostValue]'],
    ["external-typed-tail", "[1]", '["x"] + [toDate(hostValue)]'],
    ["ext-list-level", "[[1], hostValue]", '[["x"]]'],
    ["ext-before-known", "[hostValue, 1]", '["x"]'],
    ["ext-call", "[1, toNumber(hostValue)]", '["x"]'],
  ])
    add(name, `let xs = ${left}\nlet both = xs + ${right}`, ["let xs = ", "let xs: TYPE = "]);
  for (const [name, type, value, right] of [
    ["written-union", "list[integer | boolean]", "[1]", '["x"]'],
    ["written-other-value", "list[integer | boolean]", "[true]", '["x"]'],
    ["written-union-null", "list[integer | boolean | null]", "[1]", '["x"]'],
    ["written-nested-union", "list[list[integer | boolean]]", "[[1]]", '[["x"]]'],
    ["written-optional-union", "list[list[integer | boolean]?]", "[[1]]", '[["x"]]'],
    ["written-number-union", "list[number | boolean]", "[1]", '["x"]'],
    ["written-number-copy", "list[number]", "[1]", '["x"]'],
    ["written-object-union", "list[object | integer]", "[1]", '["x"]'],
  ]) {
    add(name, `let xs: ${type} = ${value}\nlet both = xs + ${right}`, [
      new RegExp("let xs: [^=]+ = "),
      "let xs: TYPE = ",
    ]);
    add(
      name + "-copy",
      `let source: ${type} = ${value}\nlet xs = source\nlet both = xs + ${right}`,
      ["let xs = ", "let xs: TYPE = "],
    );
    add(
      name + "-call",
      `function make: ${type} { return ${value} }\nlet xs = make()\nlet both = xs + ${right}`,
      ["let xs = ", "let xs: TYPE = "],
    );
    add(
      name + "-call-direct",
      `function make: ${type} { return ${value} }\nlet both = make() + ${right}`,
      ["let both = ", "let both: TYPE = "],
    );
  }
  for (const [name, value, right] of [
    ["nullable", "[1, null]", '["x"]'],
    ["nested-nullable", "[[1], null]", '[["x"]]'],
    ["deep-nullable", "[[[1], null], null]", '[[["x"]]]'],
    ["number", "[1, 1.5]", '["x"]'],
    ["external-number", "[1, hostValue / 2]", '["x"]'],
  ]) {
    for (const selection of ["first", "last", "random"]) {
      // A `values` fix here is tested by retyping the property initializer the += reads.
      add(
        `own-${selection}-${name}`,
        `let box = {${selection}: {items: ${value}}}\nbox.${selection}.items += ${right}`,
        [`items: ${value}`, `items: typed`],
      );
    }
    add(`call-${name}`, `function make { return ${value} }\nlet both = make() + ${right}`, [
      "let both = ",
      "let both: TYPE = ",
    ]);
    add(`parameter-${name}`, `function f(xs = ${value}) { return xs + ${right} }\nsay f().length`, [
      "xs = ",
      "xs: TYPE = ",
    ]);
    add(`late-mutated-${name}`, `let xs = ${value}\nlet both = xs + ${right}\nxs.add(null)`, [
      "let xs = ",
      "let xs: TYPE = ",
    ]);
  }
  for (const [name, body] of [
    ["left-written-root", 'let xs = [1]\nlet both = xs + ["x"] + [true] + [null]'],
    ["right-written-root", 'let ys = ["x", null]\nlet both = [1] + ys + [true]'],
    [
      "call-later-return",
      'function make(n: boolean) { if n { return [1, null] }\nreturn [2, null] }\nlet both = make(true) + ["x"]',
    ],
    ["object-shape", "let xs = [{n: 1}]\nlet both = xs + [true]"],
    ["object-multi", "let xs = [[{n: {a: 1}}, null], null]\nlet both = xs + [[true]]"],
    [
      "own-written-union",
      'let typed: list[integer | boolean | null] = [1]\nlet box = {first: {items: typed}}\nbox.first.items += ["x"]',
    ],
    [
      "narrowed-external",
      "if hostValue is string {\nlet xs = [1, hostValue]\nlet both = xs + [true]\n}",
    ],
  ])
    add(name, body, [
      body.includes("let xs = ")
        ? "let xs = "
        : body.includes("let ys = ")
          ? "let ys = "
          : "let both = ",
      body.includes("let xs = ")
        ? "let xs: TYPE = "
        : body.includes("let ys = ")
          ? "let ys: TYPE = "
          : "let both: TYPE = ",
    ]);
  for (const [name, op] of [
    ["null", "xs.add(null)"],
    ["fraction", "xs.add(1.5)"],
  ])
    for (const when of ["before", "after"]) {
      add(
        `assigned-${name}-${when}`,
        `let xs = [1]\n${when === "before" ? op + "\n" : ""}let both = xs + ["x"]\n${when === "after" ? op : ""}`,
        ["let xs = ", "let xs: TYPE = "],
      );
      add(
        `stored-${name}-${when}`,
        `let xs = [1]\n${when === "before" ? "xs[0] = " + (name === "null" ? "null" : "1.5") + "\n" : ""}let both = xs + ["x"]\n${when === "after" ? "xs[0] = " + (name === "null" ? "null" : "1.5") : ""}`,
        ["let xs = ", "let xs: TYPE = "],
      );
    }
  return cases.map((c, i) => [c.name ?? c.id ?? String(i), c.source]);
})();
export const checks = ["publication", "stops"];

// The pasted forms and typed holds the recorded runs compiled, each original's suggested fix pasted in as the compiler
// of its tree wrote it: from their results (`paste/extended2.out`) and those of the same driver's two later runs on
// 64105f339 (`pre-rebase-a0ee092f3/` and `run/`).
const captured = [
  // each scalar kind at each depth: its pasted fix, the list typed as the union with the other operand's type, and its
  // typed hold
  ...SCALARS.flatMap(([element, type], i) => {
    const [other, otherType] = i === 2 ? ["1", "integer"] : ['"x"', "string"];
    return [0, 1, 2].flatMap((depth) => {
      const nest = (x) => "[".repeat(depth + 1) + x + "]".repeat(depth + 1);
      const typed = `${"list[".repeat(depth + 1)}${type} | ${otherType}${"]".repeat(depth + 1)}`;
      return [
        [
          `kinds-${i}-depth-${depth}/pasted`,
          `let xs: ${typed} = ${nest(element)}\nlet both = xs + ${nest(other)}\nexit\n`,
        ],
        [
          `kinds-${i}-depth-${depth}/holds.typed`,
          `let checkValues: ${typed} = ${nest(element + ", " + other)}\nsay checkValues.length\nexit\n`,
        ],
      ];
    });
  }),
  [
    "external-nested-number/pasted",
    'let xs: list[list[list[number | duration | calendarDuration | angle | string]?]?] = [[[1, hostValue / 2], null], null]\nlet both = xs + [[["x"]]]\nexit\n',
  ],
  [
    "external-nested-plain/pasted",
    'let xs: list[list[integer | string]?] = [[1, hostValue], null]\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "external-nested-string/pasted",
    'let xs: list[list[integer | string]?] = [[1, toString(hostValue)], null]\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "external-only-tail/pasted",
    'let xs: list[integer | string] = [1]\nlet both = xs + ["x"] + [hostValue]\nexit\n',
  ],
  [
    "external-typed-tail/pasted",
    'let xs: list[integer | string | date] = [1]\nlet both = xs + ["x"] + [toDate(hostValue)]\nexit\n',
  ],
  [
    "ext-list-level/pasted",
    'let xs: list[list[integer | string]] = [[1], hostValue]\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "ext-before-known/pasted",
    'let xs: list[integer | string] = [hostValue, 1]\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "ext-call/pasted",
    'let xs: list[number | string] = [1, toNumber(hostValue)]\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-union/pasted",
    'let xs: list[integer | boolean | string] = [1]\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-union-copy/pasted",
    'let source: list[integer | boolean] = [1]\nlet xs: list[integer | boolean | string] = source\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-union-call/pasted",
    'function make: list[integer | boolean] { return [1] }\nlet xs: list[integer | boolean | string] = make()\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-union-call-direct/pasted",
    'function make: list[integer | boolean] { return [1] }\nlet both: list[integer | boolean | string] = make() + ["x"]\nexit\n',
  ],
  [
    "written-other-value/pasted",
    'let xs: list[integer | boolean | string] = [true]\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-other-value-copy/pasted",
    'let source: list[integer | boolean] = [true]\nlet xs: list[integer | boolean | string] = source\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-other-value-call/pasted",
    'function make: list[integer | boolean] { return [true] }\nlet xs: list[integer | boolean | string] = make()\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-other-value-call-direct/pasted",
    'function make: list[integer | boolean] { return [true] }\nlet both: list[integer | boolean | string] = make() + ["x"]\nexit\n',
  ],
  [
    "written-union-null/pasted",
    'let xs: list[integer | boolean | string | null] = [1]\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-union-null-copy/pasted",
    'let source: list[integer | boolean | null] = [1]\nlet xs: list[integer | boolean | string | null] = source\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-union-null-call/pasted",
    'function make: list[integer | boolean | null] { return [1] }\nlet xs: list[integer | boolean | string | null] = make()\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-union-null-call-direct/pasted",
    'function make: list[integer | boolean | null] { return [1] }\nlet both: list[integer | boolean | string | null] = make() + ["x"]\nexit\n',
  ],
  [
    "written-nested-union/pasted",
    'let xs: list[list[integer | boolean | string]] = [[1]]\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "written-nested-union-copy/pasted",
    'let source: list[list[integer | boolean]] = [[1]]\nlet xs: list[list[integer | boolean | string]] = source\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "written-nested-union-call/pasted",
    'function make: list[list[integer | boolean]] { return [[1]] }\nlet xs: list[list[integer | boolean | string]] = make()\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "written-nested-union-call-direct/pasted",
    'function make: list[list[integer | boolean]] { return [[1]] }\nlet both: list[list[integer | boolean | string]] = make() + [["x"]]\nexit\n',
  ],
  [
    "written-optional-union/pasted",
    'let xs: list[list[integer | boolean | string]?] = [[1]]\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "written-optional-union-copy/pasted",
    'let source: list[list[integer | boolean]?] = [[1]]\nlet xs: list[list[integer | boolean | string]?] = source\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "written-optional-union-call/pasted",
    'function make: list[list[integer | boolean]?] { return [[1]] }\nlet xs: list[list[integer | boolean | string]?] = make()\nlet both = xs + [["x"]]\nexit\n',
  ],
  [
    "written-optional-union-call-direct/pasted",
    'function make: list[list[integer | boolean]?] { return [[1]] }\nlet both: list[list[integer | boolean | string]?] = make() + [["x"]]\nexit\n',
  ],
  [
    "written-number-union/pasted",
    'let xs: list[number | boolean | string] = [1]\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-number-union-copy/pasted",
    'let source: list[number | boolean] = [1]\nlet xs: list[number | boolean | string] = source\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-number-union-call/pasted",
    'function make: list[number | boolean] { return [1] }\nlet xs: list[number | boolean | string] = make()\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-number-union-call-direct/pasted",
    'function make: list[number | boolean] { return [1] }\nlet both: list[number | boolean | string] = make() + ["x"]\nexit\n',
  ],
  [
    "written-number-copy/pasted",
    'let xs: list[number | string] = [1]\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-number-copy-copy/pasted",
    'let source: list[number] = [1]\nlet xs: list[number | string] = source\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-number-copy-call/pasted",
    'function make: list[number] { return [1] }\nlet xs: list[number | string] = make()\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-number-copy-call-direct/pasted",
    'function make: list[number] { return [1] }\nlet both: list[number | string] = make() + ["x"]\nexit\n',
  ],
  [
    "written-object-union/pasted",
    'let xs: list[object | integer | string] = [1]\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-object-union-copy/pasted",
    'let source: list[object | integer] = [1]\nlet xs: list[object | integer | string] = source\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-object-union-call/pasted",
    'function make: list[object | integer] { return [1] }\nlet xs: list[object | integer | string] = make()\nlet both = xs + ["x"]\nexit\n',
  ],
  [
    "written-object-union-call-direct/pasted",
    'function make: list[object | integer] { return [1] }\nlet both: list[object | integer | string] = make() + ["x"]\nexit\n',
  ],
  [
    "own-first-nullable/pasted",
    'let typed: list[integer | string | null] = [1, null]\nlet box = {first: {items: typed}}\nbox.first.items += ["x"]\nexit\n',
  ],
  [
    "own-last-nullable/pasted",
    'let typed: list[integer | string | null] = [1, null]\nlet box = {last: {items: typed}}\nbox.last.items += ["x"]\nexit\n',
  ],
  [
    "own-random-nullable/pasted",
    'let typed: list[integer | string | null] = [1, null]\nlet box = {random: {items: typed}}\nbox.random.items += ["x"]\nexit\n',
  ],
  [
    "call-nullable/pasted",
    'function make { return [1, null] }\nlet both: list[integer | string | null] = make() + ["x"]\nexit\n',
  ],
  [
    "parameter-nullable/pasted",
    'function f(xs: list[integer | string | null] = [1, null]) { return xs + ["x"] }\nsay f().length\nexit\n',
  ],
  [
    "late-mutated-nullable/pasted",
    'let xs: list[integer | string | null] = [1, null]\nlet both = xs + ["x"]\nxs.add(null)\nexit\n',
  ],
  [
    "own-first-nested-nullable/pasted",
    'let typed: list[list[integer | string]?] = [[1], null]\nlet box = {first: {items: typed}}\nbox.first.items += [["x"]]\nexit\n',
  ],
  [
    "own-last-nested-nullable/pasted",
    'let typed: list[list[integer | string]?] = [[1], null]\nlet box = {last: {items: typed}}\nbox.last.items += [["x"]]\nexit\n',
  ],
  [
    "own-random-nested-nullable/pasted",
    'let typed: list[list[integer | string]?] = [[1], null]\nlet box = {random: {items: typed}}\nbox.random.items += [["x"]]\nexit\n',
  ],
  [
    "call-nested-nullable/pasted",
    'function make { return [[1], null] }\nlet both: list[list[integer | string]?] = make() + [["x"]]\nexit\n',
  ],
  [
    "parameter-nested-nullable/pasted",
    'function f(xs: list[list[integer | string]?] = [[1], null]) { return xs + [["x"]] }\nsay f().length\nexit\n',
  ],
  [
    "late-mutated-nested-nullable/pasted",
    'let xs: list[list[integer | string]?] = [[1], null]\nlet both = xs + [["x"]]\nxs.add(null)\nexit\n',
  ],
  [
    "own-first-deep-nullable/pasted",
    'let typed: list[list[list[integer | string]?]?] = [[[1], null], null]\nlet box = {first: {items: typed}}\nbox.first.items += [[["x"]]]\nexit\n',
  ],
  [
    "own-last-deep-nullable/pasted",
    'let typed: list[list[list[integer | string]?]?] = [[[1], null], null]\nlet box = {last: {items: typed}}\nbox.last.items += [[["x"]]]\nexit\n',
  ],
  [
    "own-random-deep-nullable/pasted",
    'let typed: list[list[list[integer | string]?]?] = [[[1], null], null]\nlet box = {random: {items: typed}}\nbox.random.items += [[["x"]]]\nexit\n',
  ],
  [
    "call-deep-nullable/pasted",
    'function make { return [[[1], null], null] }\nlet both: list[list[list[integer | string]?]?] = make() + [[["x"]]]\nexit\n',
  ],
  [
    "parameter-deep-nullable/pasted",
    'function f(xs: list[list[list[integer | string]?]?] = [[[1], null], null]) { return xs + [[["x"]]] }\nsay f().length\nexit\n',
  ],
  [
    "late-mutated-deep-nullable/pasted",
    'let xs: list[list[list[integer | string]?]?] = [[[1], null], null]\nlet both = xs + [[["x"]]]\nxs.add(null)\nexit\n',
  ],
  [
    "own-first-number/pasted",
    'let typed: list[number | string] = [1, 1.5]\nlet box = {first: {items: typed}}\nbox.first.items += ["x"]\nexit\n',
  ],
  [
    "own-last-number/pasted",
    'let typed: list[number | string] = [1, 1.5]\nlet box = {last: {items: typed}}\nbox.last.items += ["x"]\nexit\n',
  ],
  [
    "own-random-number/pasted",
    'let typed: list[number | string] = [1, 1.5]\nlet box = {random: {items: typed}}\nbox.random.items += ["x"]\nexit\n',
  ],
  [
    "call-number/pasted",
    'function make { return [1, 1.5] }\nlet both: list[number | string] = make() + ["x"]\nexit\n',
  ],
  [
    "parameter-number/pasted",
    'function f(xs: list[number | string] = [1, 1.5]) { return xs + ["x"] }\nsay f().length\nexit\n',
  ],
  [
    "late-mutated-number/pasted",
    'let xs: list[number | string | null] = [1, 1.5]\nlet both = xs + ["x"]\nxs.add(null)\nexit\n',
  ],
  [
    "own-first-external-number/pasted",
    'let typed: list[number | string] = [1, hostValue / 2]\nlet box = {first: {items: typed}}\nbox.first.items += ["x"]\nexit\n',
  ],
  [
    "own-last-external-number/pasted",
    'let typed: list[number | string] = [1, hostValue / 2]\nlet box = {last: {items: typed}}\nbox.last.items += ["x"]\nexit\n',
  ],
  [
    "own-random-external-number/pasted",
    'let typed: list[number | string] = [1, hostValue / 2]\nlet box = {random: {items: typed}}\nbox.random.items += ["x"]\nexit\n',
  ],
  [
    "call-external-number/pasted",
    'function make { return [1, hostValue / 2] }\nlet both: list[number | duration | calendarDuration | angle | string] = make() + ["x"]\nexit\n',
  ],
  [
    "parameter-external-number/pasted",
    'function f(xs: list[number | duration | calendarDuration | angle | string] = [1, hostValue / 2]) { return xs + ["x"] }\nsay f().length\nexit\n',
  ],
  [
    "late-mutated-external-number/pasted",
    'let xs: list[number | string | duration | calendarDuration | angle | null] = [1, hostValue / 2]\nlet both = xs + ["x"]\nxs.add(null)\nexit\n',
  ],
  [
    "left-written-root/pasted",
    'let xs: list[integer | string | boolean | null] = [1]\nlet both = xs + ["x"] + [true] + [null]\nexit\n',
  ],
  [
    "right-written-root/pasted",
    'let ys: list[integer | string | boolean | null] = ["x", null]\nlet both = [1] + ys + [true]\nexit\n',
  ],
  [
    "call-later-return/pasted",
    'function make(n: boolean) { if n { return [1, null] }\nreturn [2, null] }\nlet both: list[integer | string | null] = make(true) + ["x"]\nexit\n',
  ],
  [
    "object-shape/pasted",
    "let xs: list[object | boolean] = [{n: 1}]\nlet both = xs + [true]\nexit\n",
  ],
  [
    "object-multi/pasted",
    "let xs: list[list[object | boolean | null]?] = [[{n: {a: 1}}, null], null]\nlet both = xs + [[true]]\nexit\n",
  ],
  [
    "own-written-union/pasted",
    'let typed: list[integer | boolean | string | null] = [1]\nlet box = {first: {items: typed}}\nbox.first.items += ["x"]\nexit\n',
  ],
  [
    "narrowed-external/pasted",
    "if hostValue is string {\nlet xs: list[integer | boolean] = [1, hostValue]\nlet both = xs + [true]\n}\nexit\n",
  ],
  [
    "assigned-null-before/pasted",
    'let xs: list[integer | string | null] = [1]\nxs.add(null)\nlet both = xs + ["x"]\n\nexit\n',
  ],
  [
    "stored-null-before/pasted",
    'let xs: list[integer | string | null] = [1]\nxs[0] = null\nlet both = xs + ["x"]\n\nexit\n',
  ],
  [
    "assigned-null-after/pasted",
    'let xs: list[integer | string | null] = [1]\nlet both = xs + ["x"]\nxs.add(null)\nexit\n',
  ],
  [
    "stored-null-after/pasted",
    'let xs: list[integer | string | null] = [1]\nlet both = xs + ["x"]\nxs[0] = null\nexit\n',
  ],
  [
    "assigned-fraction-before/pasted",
    'let xs: list[number | string] = [1]\nxs.add(1.5)\nlet both = xs + ["x"]\n\nexit\n',
  ],
  [
    "stored-fraction-before/pasted",
    'let xs: list[number | string] = [1]\nxs[0] = 1.5\nlet both = xs + ["x"]\n\nexit\n',
  ],
  [
    "assigned-fraction-after/pasted",
    'let xs: list[number | string] = [1]\nlet both = xs + ["x"]\nxs.add(1.5)\nexit\n',
  ],
  [
    "stored-fraction-after/pasted",
    'let xs: list[number | string] = [1]\nlet both = xs + ["x"]\nxs[0] = 1.5\nexit\n',
  ],
];
export const cases = [...generated, ...captured];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node extended2.mjs <tree>",
      "<evidence>/1310/9a9b4382435f5eec49fd995ce5b171b7c2c012d8/tools/queue-r3.sh:28",
    ],
  ],
  sources: 288,
  sha256: "363de4f76aef1fde78f9e1c5f36148abbd95ecfe1f44efa5b2becbec335bd724",
};
