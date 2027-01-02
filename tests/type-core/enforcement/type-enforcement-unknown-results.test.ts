// Operation results at typed stores, in function calls and inside collections.

import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileSource } from "../../../src/compiler.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";
import {
  mismatches,
  codes,
  sayTexts,
  stated,
} from "../../helpers/type-core/type-enforcement-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("a known argument gives a type error while computed loads give warnings", () => {
  assert.deepEqual(
    compileSource(
      [
        "function pick(value) {",
        "    return value",
        "}",
        "let count = 0",
        'count = pick("x")',
        'count = load "co" + "unt", default: 0',
        'let stored: integer = load "st" + "ored", default: 0',
        "exit",
      ].join("\n"),
    ).diagnostics.map(({ severity, code, span }) => [severity, code, span.start.line + 1]),
    [
      ["error", "TSV041", 5],
      ["warning", "TSV041", 6],
      ["warning", "TSV041", 7],
    ],
  );
});

const inFunction = (...body: string[]): string =>
  ["function f(x, z) {", ...body.map((line) => `    ${line}`), "}", "f(8, 2)", "exit"].join("\n");

/** `inFunction` with arguments loaded by computed keys, so that their types are known only when the script runs. */
const inLoadedFunction = (...body: string[]): string =>
  [
    "function f(x, z) {",
    ...body.map((line) => `    ${line}`),
    "}",
    'f(load("x" + "", default: 8), load("z" + "", default: 2))',
    "exit",
  ].join("\n");

test("operations on numeric arguments must fit the receiving place", () => {
  assert.deepEqual(mismatches(inFunction("let y: string = x / 4", "say y")), [
    [
      "TSV041",
      "'y' is declared as text (string), so it cannot take a number. To show the value as text, write '\"${x / 4}\"'.",
      "x / 4",
    ],
  ]);
  for (const body of [
    ['let y: string = "a"', "y = x / z", "say y"],
    ["let y: string? = -x", "say y"],
    ["let y: boolean = x % 4", "say y"],
    ["let items: list[string] = []", "items.add(x * 4)"],
    ["g(x - 4)"],
    ["let y: string = (x / 4) + 1", "say y"],
    // A place without a written type keeps the type its values decided.
    ['let y = "a"', "y = x / z", "say y"],
    ['let ys = ["a"]', "ys.add(x * 4)"],
    ['let o = { a: "t" }', "o.a = x / 4", "say o"],
  ])
    assert.deepEqual(
      mismatches(`function g(s: string) {\n    say s\n}\n${inFunction(...body)}`).map(
        ([code]) => code,
      ),
      ["TSV041"],
      body.join("; "),
    );
  assert.equal(
    mismatches(inFunction("let y: string = (x / 4) + 1", "say y"))[0]?.[1] ?? "",
    "'y' is declared as text (string), so it cannot take a number. To show the value as text, write '\"${(x / 4) + 1}\"'.",
  );
  assert.equal(
    mismatches(inFunction("let y: boolean = x / 4", "say y"))[0]?.[1] ?? "",
    "'y' is declared as true or false (boolean), so it cannot take a number. To allow both, put the type before '=' in the declaration, as in ': boolean | number'.",
  );
  assert.equal(
    // #6410: the suggested interpolation uses a placeholder in place of x / 4.
    mismatches("function f(x): string {\n    return x / 4\n}\nsay f(8)\nexit")[0]?.[1],
    "'f' returns string, so it cannot return a number. To show it as text, write \"${value}\".",
  );
  assert.deepEqual(
    codes(
      inFunction(
        "let whole: integer = x / 4",
        "let ratio: number = x / z",
        "let span: duration = x * 2",
        'let text: string = x + "!"',
        "let joined: list = x + [1]",
        "let day: date = x + 1 calendar day",
        "let either: string | number = x / 4",
        "let count = 1",
        "count = x / 4",
        "count += x / 4",
        "let box = { t: null }",
        "box.t = x * 2",
        "let ys = []",
        "ys.add(x / 4)",
        "say ratio",
      ),
    ),
    [
      ["TSV041", "x / 4"],
      ["TSV041", "x * 2"],
      ["TSV043", 'x + "!"'],
      ["TSV043", "x + [1]"],
      ["TSV043", "x + 1 calendar day"],
    ],
  );
});

const withOneArgument = (...body: string[]): string =>
  ["function f(x) {", ...body.map((line) => `    ${line}`), "}", "f(8)", "exit"].join("\n");

// V30 §11: `f(8)` makes `x` a whole number, so `x / 4` is a number that decides the place first (V30 §12); the later
// value of another type is the error.
test("an add of a quotient decides the list before a conflicting text element", () => {
  assert.deepEqual(
    mismatches(withOneArgument("let ys = []", "ys.add(x / 4)", 'ys.add("a")', "say ys")),
    [
      [
        "TSV041",
        "'ys', declared on line 2, holds numbers (list[number]) since line 3, so it cannot contain text (string). To allow both, put the type before '=' in the declaration, as in ': list[number | string]'.",
        '"a"',
      ],
    ],
  );
});

for (const [form, expected, ...body] of [
  ["addAll", [["error", "TSV041", '"a"']], "let ys = []", "ys.addAll([x / 4])", 'ys.add("a")'],
  ["a list assignment", [["error", "TSV044", '"a"']], "let ys = []", 'ys = [x / 4, "a"]'],
  [
    "an indexed store",
    [["error", "TSV041", '"a"']],
    "let ys = [null]",
    "ys[0] = x / 4",
    'ys.add("a")',
  ],
  [
    "a dict store",
    [["error", "TSV041", '"a"']],
    "let d = dict {}",
    'd["k"] = x / 4',
    'd["j"] = "a"',
  ],
  ["a set add", [["error", "TSV041", '"a"']], "let s = set[]", "s.add(x / 4)", 's.add("a")'],
  ["a variable store", [["error", "TSV041", "true"]], "let y = null", "y = x / 4", "y = true"],
  [
    "a property store",
    [["error", "TSV041", '"t"']],
    "let o = { a: null }",
    "o.a = x / 4",
    'o.a = "t"',
  ],
  [
    "an object store",
    [["error", "TSV041", '"t"']],
    "let o = { a: null }",
    "o = { a: x / 4 }",
    'o.a = "t"',
  ],
  [
    "a nested store",
    [["error", "TSV041", '"t"']],
    "let ys = [{ a: null }]",
    "ys[0].a = x / 4",
    'ys[0].a = "t"',
  ],
  // (the loop variable copies an element of a list that is still empty, so its own store decides it)
  ["a loop variable", [], "let ys = []", "for y in ys {", "    y = x / 4", "}", 'ys.add("a")'],
  [
    "an unreachable add",
    [
      ["error", "TSV041", '"a"'],
      ["warning", "TSV065", "ys.add(x / 4)"],
    ],
    "let ys = []",
    "if false {",
    "    ys.add(x / 4)",
    "}",
    'ys.add("a")',
  ],
] as const)
  test(`a quotient that comes first decides the place in ${form}`, () => {
    assert.deepEqual(stated(withOneArgument(...body, "say 1")), expected, body.join("; "));
  });

test("a quotient added in a called function decides the list before a conflicting text element", () => {
  assert.deepEqual(
    stated(
      'let ys = []\nfunction g(x) {\n    ys.add(x / 4)\n    return 1\n}\nfunction f(x) {\n    let n = g(x)\n    ys.add("a")\n    say n\n}\nf(8)\nexit',
    ),
    [["error", "TSV041", '"a"']],
  );
});

test("a quotient fits numbers and a product conflicts with a duration", () => {
  assert.deepEqual(
    sayTexts(
      withOneArgument(
        "let ys = []",
        "ys.add(x / 4)",
        "ys.add(1)",
        "let y = null",
        "y = x / 4",
        "y = 1.5",
        "let o = { a: null }",
        "o.a = x / 4",
        "say ys",
        "say y",
        "say o",
      ),
    ),
    ["[2, 1]", "1.5", "{ a: 2 }"],
  );
  assert.deepEqual(
    codes(withOneArgument("let spans = []", "spans.add(x * 2)", "spans.add(3 s)", "say spans")),
    [["TSV041", "3 s"]],
  );
});

const run = (...body: string[]): string[] => {
  const source = [
    "function f(x) {",
    ...body.map((line) => `    ${line}`),
    "}",
    "f(8)",
    "exit",
  ].join("\n");
  assert.deepEqual(mismatches(source), [], source);
  const result = playValid(source);
  assert.equal(result.failure, null, source);
  return result.said;
};

for (const members of ["list[string] | list[number]", "list[number] | list[string]"])
  test(`a division result fits ${members}`, () => {
    assert.deepEqual(run(`let ys: ${members} = [x / 4]`, "say ys"), ["[2]"], members);
  });

test("a division result fits one member of a set union", () => {
  assert.deepEqual(run("let ys: set[string] | set[number] = set[x / 4]", "say ys"), ["[2]"]);
});

test("a division result fits one member of a dict union", () => {
  assert.deepEqual(
    run("let ys: dict[string, string] | dict[string, number] = dict{ a: x / 4 }", "say ys"),
    ['dict{ "a": 2 }'],
  );
});

test("a nested list union accepts a row of division results", () => {
  assert.deepEqual(
    run(
      "let rows: list[list[string]] | list[list[number]] = [[1.5]]",
      "rows.add([x / 4])",
      "say rows",
    ),
    ["[[1.5], [2]]"],
  );
});

for (const members of [
  "list[list[string]] | list[list[number]]",
  "list[list[number]] | list[list[string]]",
])
  test(`a parameter accepts rows fitting ${members}`, () => {
    assert.deepEqual(
      mismatches(
        [
          `function g(rows: ${members}, x) {`,
          "    rows.add([x / 4])",
          "    rows.addAll([[x / 4]])",
          "}",
          "exit",
        ].join("\n"),
      ),
      [],
      members,
    );
  });

test("a numeric sum cannot initialize text or join a text operand", () => {
  assert.deepEqual(mismatches(inFunction("let y: string = (x / 4) + z", "say y")), [
    [
      "TSV041",
      "'y' is declared as text (string), so it cannot take a number. To show the value as text, write '\"${(x / 4) + z}\"'.",
      "(x / 4) + z",
    ],
  ]);
  assert.deepEqual(mismatches(inFunction('say (x / 4) + "!"')), [
    [
      "TSV043",
      "'+' joins text only with other text, not with a number. Put the value in the text as '${x / 4}' instead.",
      '(x / 4) + "!"',
    ],
  ]);
});

for (const [kind, declaration] of [
  ["declared", 'let y: string = "a"'],
  ["inferred", 'let y = "a"'],
] as const)
  test(`adding a quotient to ${kind} text identifies the quotient`, () => {
    assert.deepEqual(
      mismatches(inFunction(declaration, "y += x / 4", "say y")),
      [
        [
          "TSV041",
          "'y' holds text (string), so the result of '/', which is a number or a duration or a calendar duration or an angle, cannot be added to it. Put the result in the text instead, as in 'y += \"${x / 4}\"'.",
          "x / 4",
        ],
      ],
      declaration,
    );
  });

test("a quotient fits neither text nor boolean lists", () => {
  assert.deepEqual(
    mismatches(inFunction("let ys: list[string] | list[boolean] = [x / 4]", "say ys")),
    [
      [
        "TSV041",
        "'ys' is declared as list[string] | list[boolean], so it cannot contain the result of '/', which is a number or a duration or a calendar duration or an angle. To show it as text, write \"${x / 4}\".",
        "x / 4",
      ],
    ],
  );
});

test("a quotient in a boolean or date list suggests changing its element type", () => {
  assert.match(
    mismatches(inFunction("let zs: list[boolean] | list[date] = [x / 4]", "say zs"))[0]?.[1] ?? "",
    /cannot contain the result of '\/'.* Change the type of 'zs' so its elements can hold that result\.$/u,
  );
});

for (const [form, failing, wrap] of [
  ["a left operand", 'say ("a" * x) * (z + "a")', inLoadedFunction],
  ["a right operand", 'say (z + "a") * ("a" * x)', inLoadedFunction],
  ["an outer sum", 'say (("a" * x) * (z + "a")) + 1', inLoadedFunction],
  ["a text initializer", 'let s: string = (("a" * x) * (z + "a")) + 1', inLoadedFunction],
  ["a text assignment", 'let t: string = "a"\nt += (("a" * x) * (z + "a")) + 1', inFunction],
  [
    "a nested list",
    'let ys: list[list[string]] | list[list[boolean]] = [[(("a" * x) * (z + "a")) + 1]]',
    inFunction,
  ],
] as const)
  test(`an invalid product inside ${form} is reported once`, () => {
    assert.deepEqual(
      mismatches(wrap(...failing.split("\n"))).map(([code, , text]) => [code, text]),
      [["TSV043", '"a" * x']],
      failing,
    );
  });

test("nested union members check the inner quotient", () => {
  assert.deepEqual(
    mismatches(
      inFunction("let ys: list[list[string]] | list[list[boolean]] = [[x / 4]]", "say ys"),
    ),
    [
      [
        "TSV041",
        "'ys' is declared as list[list[string]] | list[list[boolean]], so it cannot contain the result of '/', which is a number or a duration or a calendar duration or an angle. To show it as text, write \"${x / 4}\".",
        "x / 4",
      ],
    ],
  );
});

for (const [form, store] of [
  ["dict", "let ys: list[dict[string, string]] | list[dict[string, boolean]] = [dict{ a: x / 4 }]"],
  ["set", "let ys: list[set[string]] | list[set[boolean]] = [set[x / 4]]"],
  ["list", "let ys: list[list[boolean]] | list[list[date]] = [[true], [x / 4]]"],
] as const)
  test(`a union rejects a quotient in a nested ${form}`, () => {
    assert.deepEqual(
      mismatches(inFunction(store, "say ys")).map(([code]) => code),
      ["TSV041"],
      store,
    );
  });

for (const members of ["list[null] | list[string]", "list[string] | list[null]"])
  test(`a quotient cannot initialize ${members}`, () => {
    assert.deepEqual(
      mismatches(inFunction(`let ys: ${members} = [x / 4]`, "say ys")).map(([code, , text]) => [
        code,
        text,
      ]),
      [["TSV041", "x / 4"]],
      members,
    );
  });

test("a nested union names the leaf no member holds", () => {
  assert.deepEqual(
    mismatches(
      inFunction(
        "let ys: list[list | (set[list[string]])] | list[list[list[string]] | (set[list[date]])] = [[[x / 4]], set[[z / 2]]]",
        "say ys",
      ),
    )
      .filter(([code]) => code === "TSV041")
      .map(([, , text]) => text),
    ["z / 2"],
  );
});

test("operation results used in compound assignments and union literals", () => {
  assert.deepEqual(
    mismatches(
      inFunction(
        "let text: string = x + z",
        "let whole: integer = 1",
        "whole += x / 4",
        "let ratio: number = 1",
        "ratio -= (x * 2) / z",
        "let span: duration = 1 s",
        "span += x * z",
        'let more: string = "a"',
        "more += x",
        "say (x / 4) * (z / 2)",
        "let rows: list[list[number]] | list[list[string]] = [[x / 4]]",
        "let maybe: list[null] | list[number] = [x / 4]",
        "say text",
      ),
    ),
    [],
  );
});
