// A place keeps its declared or inferred type: variables, elements, optional types, handles, literals and choice
// results, and the fix that writes another type.

import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  mismatches,
  codes,
  sayTexts,
  worded,
  stated,
} from "../../helpers/type-core/type-enforcement-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("a variable keeps its declared or inferred type", () => {
  assert.deepEqual(mismatches('let score: number = "high"\nexit'), [
    [
      "TSV041",
      "'score' is declared as a number, so it cannot take text (string). To allow both, put the type before '=' in the declaration, as in ': number | string'.",
      '"high"',
    ],
  ]);
  assert.deepEqual(mismatches('let score = 10\nscore = "high"\nexit'), [
    [
      "TSV041",
      "'score' holds a whole number (integer) since line 1, so it cannot take text (string). To allow both, put the type before '=' in the declaration, as in ': integer | string'.",
      '"high"',
    ],
  ]);
  assert.deepEqual(mismatches('let answer = askText "Name?"\nanswer = 5\nexit'), [
    [
      "TSV041",
      "'answer' holds text (string) since line 1, so it cannot take a whole number (integer). To show '5' as text, write '\"${5}\"'. To keep different types in one variable, list them before '=' in its declaration, as in ': string | integer'. If a use needs just one type, keep the other values in a separate variable.",
      "5",
    ],
  ]);
});

test("compound assignment keeps the variable's type", () => {
  // #6410: the fraction errors omit the alternatives number and list[number].
  assert.deepEqual(mismatches("let count = 1\ncount += 2\ncount -= 1\nexit"), []);
  assert.deepEqual(mismatches("let count: integer = 1\ncount += 0.5\nexit"), [
    [
      "TSV041",
      "'count' is declared as a whole number (integer), so it cannot take a number. Round the number with the floor, round or ceil function first.",
      "0.5",
    ],
  ]);
  assert.deepEqual(mismatches("let pause = 5 s\npause -= 2 s\nexit"), []);
  assert.deepEqual(
    mismatches("let items: list[integer] = [1]\nitems[0] += 0.5\nexit")[0]?.[1],
    "'items' holds whole numbers (list[integer]), so it cannot contain a number. Round the number with the floor, round or ceil function first.",
  );
});

test("adding text to a number identifies the text", () => {
  assert.deepEqual(mismatches('let count = 1\ncount += "x"\nexit'), [
    [
      "TSV041",
      "'count' holds a whole number (integer), so text (string) cannot be added to it. Use a number instead.",
      '"x"',
    ],
  ]);
});

test("subtracting a number from a duration identifies the number", () => {
  assert.deepEqual(mismatches("let pause = 5 s\npause -= 2\nexit"), [
    [
      "TSV035",
      "'-' cannot combine a duration and a whole number (integer). A number counts as a time only with a unit after it, as in '5 s' or '(5 + 10) s'.",
      "pause -= 2",
    ],
  ]);
});

for (const [target, operator] of [
  ["count", "+="],
  ["items[0]", "-="],
])
  for (const operand of ["[2]", 'set["a"]', "{ a: 1 }", "null", "extra"])
    test(`an invalid operand of ${target} ${operator} is identified for ${operand}`, () => {
      assert.deepEqual(
        mismatches(
          `let count = 1\nlet items = [1]\nlet extra: list[integer]? = [2]\n${target} ${operator} ${operand}\nexit`,
        ).map(([code, , text]) => [code, text]),
        [
          [
            "TSV043",
            // (a list added to a whole number is the operation's error, at the statement)
            operator === "+=" && (operand === "[2]" || operand === "extra")
              ? `${target} ${operator} ${operand}`
              : operand,
          ],
        ],
        `${target} ${operator} ${operand}`,
      );
    });

test("compound assignments check computed loads at runtime", () => {
  assert.deepEqual(
    mismatches(
      'let count = 1\nlet saved = load "co" + "unt", default: null\ncount += saved\ncount -= saved\nexit',
    ),
    [],
  );
});

test("null needs an optional type", () => {
  assert.deepEqual(mismatches("let name: string = null\nexit"), [
    [
      "TSV041",
      "'name' is declared as text (string), so it cannot take null. To allow null, put the type before '=' in the declaration, as in ': string?'.",
      "null",
    ],
  ]);
  assert.deepEqual(mismatches('let name: string? = null\nname = "Ada"\nname = null\nexit'), []);
});

test("lists keep their element type, and loop variables take it", () => {
  assert.deepEqual(mismatches('let scores = [1, 2]\nscores.add("x")\nscores[0] = "y"\nexit'), [
    [
      "TSV041",
      "'scores' holds whole numbers (list[integer]) since line 1, so it cannot contain text (string). To allow both, put the type before '=' in the declaration, as in ': list[integer | string]'.",
      '"x"',
    ],
    [
      "TSV041",
      "'scores' holds whole numbers (list[integer]) since line 1, so it cannot contain text (string). To allow both, put the type before '=' in the declaration, as in ': list[integer | string]'.",
      '"y"',
    ],
  ]);
  assert.deepEqual(mismatches("let ratios = [1, 2.5]\nratios.add(3)\nexit"), []);
  assert.deepEqual(
    mismatches('let names: set[string] = set[]\nnames.add("Ada")\nnames.add(1)\nexit'),
    [
      [
        "TSV041",
        "'names' holds texts (set[string]), so it cannot contain a whole number (integer). To allow both, put the type before '=' in the declaration, as in ': set[string | integer]'.",
        "1",
      ],
    ],
  );
  assert.deepEqual(mismatches('for step in 1..=3 {\n    step = "x"\n}\nexit'), [
    [
      "TSV041",
      // No type can be written for a loop variable.
      "'step' holds a whole number (integer) since line 1, so it cannot take text (string). Use a separate variable for a value of another type.",
      '"x"',
    ],
  ]);
});

test("suggestions for typed parameters and globals name the declaration", () => {
  // V30 §11 places a parameter's declaration beside its default in the parameter list.
  assert.deepEqual(
    mismatches(
      [
        "function f(xs = [1], n = 1, m = null) {",
        '    xs.add("a")',
        "    n = null",
        '    xs = xs + ["b"]',
        '    m = askChoice 1, "c"',
        "}",
        "f()",
        "function g(xs: list[integer], a = 1, k: integer = 2) {",
        "    k = 2.5",
        "}",
        'g(["d"])',
        "g([1], 1, 3.5)",
        'global gs: list[integer] = ["e"]',
        "exit",
      ].join("\n"),
    ),
    [
      [
        "TSV041",
        "'gs' holds integer values (list[integer]), so it cannot contain text (string). To allow both, put the type before '=' in the declaration, as in ': list[integer | string]'.",
        '"e"',
      ],
      [
        "TSV041",
        "'xs' holds integer values (list[integer]), so it cannot contain text (string). To allow both, declare the parameter as 'xs: list[integer | string] = ...'.",
        '"a"',
      ],
      [
        "TSV041",
        "'n' holds a whole number (integer), so it cannot be set to null. To allow null, declare the parameter as 'n: integer? = 1'.",
        "null",
      ],
      [
        "TSV044",
        "'+' would mix a whole number (integer) and text (string). A list holds one type. To keep both, declare the parameter as 'xs: list[integer | string] = ...'.",
        'xs + ["b"]',
      ],
      [
        "TSV044",
        "This askChoice returns a whole number (integer) or text (string). A place keeps one type. To keep both, declare the parameter as 'm: integer | string = ...'.",
        'askChoice 1, "c"',
      ],
      [
        "TSV041",
        "'k' holds a whole number (integer), so it cannot be set to a number. Round it with floor(...), round(...), or ceil(...), or declare the parameter as 'k: number = 2'.",
        "2.5",
      ],
      [
        "TSV041",
        "'xs' holds integer values (list[integer]), so it cannot contain text (string). To allow both, declare the parameter as 'xs: list[integer | string]'.",
        '"d"',
      ],
      [
        "TSV041",
        "'g' takes 'k' as a whole number (integer), so it cannot take a number. Round it with floor(...), round(...), or ceil(...), or declare the parameter as 'k: number = 2'.",
        "3.5",
      ],
    ],
  );
});

test("the suggested parameter and global declarations compile", () => {
  assert.deepEqual(
    codes(
      [
        'function f(xs: list[integer | string] = [1], n: integer? = 1, m: integer | string = "") {',
        '    xs.add("a")',
        "    n = null",
        '    xs = xs + ["b"]',
        '    m = askChoice 1, "c"',
        "}",
        "f()",
        "function g(xs: list[integer | string], a = 1, k: number = 2) {",
        "    k = 2.5",
        "}",
        'g(["d"])',
        "g([1], 1, 3.5)",
        'global gs: list[integer | string] = ["e"]',
        "exit",
      ].join("\n"),
    ),
    [],
  );
});

test("properties, loop variables, computed lists and media handles get fixes without a declaration", () => {
  // The first value types an object or speaker property (V30 §15, §37). A loop variable,
  // a dict's computed list (V30 §40) and a media handle have no declaration to edit.
  // Changing the list changes only the copy (V30 §16).
  assert.deepEqual(
    mismatches(
      [
        "let door = { keys: [1] }",
        'door.keys.add("x")',
        "speaker vera { items: [1] }",
        'vera.items.add("x")',
        "for xs in [[1]] {",
        '    xs.add("y")',
        "}",
        "let d = dict{ a: 1 }",
        "d.keys.add(2)",
        'let music = playAudio async "music.mp3" {',
        "    at 1 s { music = 1 }",
        "}",
        "exit",
      ].join("\n"),
    ),
    [
      [
        "TSV041",
        "'door.keys' holds integer values (list[integer]), so it cannot contain text (string). To allow both, give 'door.keys' a first value of type list[integer | string], such as a variable declared with that type.",
        '"x"',
      ],
      [
        "TSV041",
        "'vera.items' holds integer values (list[integer]), so it cannot contain text (string). To allow both, give 'vera.items' a first value of type list[integer | string], such as a variable declared with that type.",
        '"x"',
      ],
      [
        "TSV041",
        "'xs' holds integer values (list[integer]), so it cannot contain text (string). Use a separate list for values of another type.",
        '"y"',
      ],
      [
        "TSV041",
        "'d.keys' holds string values (list[string]), so it cannot contain a whole number (integer). Use a separate list for values of another type.",
        "2",
      ],
      [
        "TSV067",
        "This changes a copy that no variable holds: 'd.keys' gives a new list each time, so the change is lost. Change the dict itself, as in 'd[key] = value' or 'd.remove(key)'.",
        "d.keys",
      ],
      [
        "TSV041",
        "'music' holds a media handle, so it cannot be set to a whole number (integer). Use a separate variable for a value of another type.",
        "1",
      ],
    ],
  );
});

test("a property with a typed first value takes both element types", () => {
  assert.deepEqual(
    sayTexts(
      [
        "let keys: list[integer | string] = [1]",
        "let door = { keys: keys }",
        'door.keys.add("x")',
        "global items: list[integer | string] = [1]",
        "speaker vera { items: items }",
        'vera.items.add("x")',
        'say "${door.keys.length} ${vera.items.length}"',
        "exit",
      ].join("\n"),
    ),
    ["2 2"],
  );
});

test("handles, speakers, and a typed load default keep their types", () => {
  assert.deepEqual(
    mismatches(
      'speaker mistress { name: "Mistress" }\nlet voice = mistress\nvoice = "x"\nexit',
    )[0]?.[0],
    "TSV041",
  );
  assert.deepEqual(mismatches("let clock = timer async 5 s\nclock = 3\nexit")[0]?.[0], "TSV041");
  assert.deepEqual(mismatches('let level: integer = load "level", default: "high"\nexit'), [
    [
      "TSV041",
      "The default '\"high\"' is text (string), but the value it stands in for is a whole number (integer). Use null or a value of that type instead, or to allow both, put the type of 'level' before '=' in the declaration, as in ': integer | string'.",
      '"high"',
    ],
  ]);
  // A load assigned to an existing place checks its default as well, as if the default were assigned.
  assert.deepEqual(
    mismatches('let count: integer = 0\ncount = load "count", default: "none"\nexit'),
    [
      [
        "TSV041",
        "The default '\"none\"' is text (string), but the value it stands in for is a whole number (integer). Use null or a value of that type instead, or to allow both, put the type of 'count' before '=' in the declaration, as in ': integer | string'.",
        '"none"',
      ],
    ],
  );
  assert.deepEqual(mismatches('let count = 0\ncount = load "count", default: 2.5\nexit'), []);
});

test("a load into an object property marks the load its default types (V30 §18)", () => {
  assert.deepEqual(
    mismatches('let tally = { n: 1 }\ntally.n = load "n", default: "x"\nexit')[0]?.[2],
    'load "n", default: "x"',
  );
});

test("a load into a list element marks the load its default types (V30 §18)", () => {
  assert.deepEqual(
    mismatches('let marks = [1]\nmarks[0] = load "m", default: "x"\nexit')[0]?.[2],
    'load "m", default: "x"',
  );
});

test("a list or set literal is checked element by element against a known element type", () => {
  assert.deepEqual(mismatches('let names: list[string] = ["a", 1]\nexit'), [
    [
      "TSV041",
      "'names' holds texts (list[string]), so it cannot contain a whole number (integer). To allow both, put the type before '=' in the declaration, as in ': list[string | integer]'.",
      "1",
    ],
  ]);
  assert.deepEqual(mismatches('let scores = [1, 2]\nscores = ["a", 3]\nexit')[0]?.[2], '"a"');
  assert.deepEqual(mismatches('let tags: set[string] = set["a", 2]\nexit')[0]?.[2], "2");
  assert.deepEqual(
    mismatches("let ratios: list[number] = [1, 2.5]\nlet marks = [null, 1]\nexit"),
    [],
  );
});

test("optional types keep their non-null type in arithmetic, elements and calls", () => {
  // #6410: the fraction errors omit the alternatives number? and list[number]?.
  assert.deepEqual(mismatches("let count: integer? = 1\ncount += 0.5\nexit"), [
    [
      "TSV041",
      "'count' is declared as a whole number (integer) or null, so it cannot take a number. Round the number with the floor, round or ceil function first.",
      "0.5",
    ],
  ]);
  assert.deepEqual(
    mismatches("let items: list[integer]? = [1]\nitems.add(2.5)\nexit")[0]?.[1],
    "'items' holds whole numbers (list[integer]), so it cannot contain a number. Round the number with the floor, round or ceil function first.",
  );
  assert.deepEqual(codes('let t: string? = "a"\nlet r = round(t)\nexit'), [["TSV043", "t"]]);
});

test("an optional list keeps its element type through a loop", () => {
  assert.deepEqual(
    mismatches(
      'let items: list[integer]? = [1]\nitems.add("bad")\nitems[0] += "x"\nfor item in items {\n    item = "x"\n}\nexit',
    ).map(([code]) => code),
    ["TSV041", "TSV041", "TSV041"],
  );
});

// ADR 0021 rule 1.9: checking for null narrows the value before use. The script calls `f`, so its body runs.
const nullable = "let items = [1]\nfunction f(n: integer?) {\n    BODY\n}\nf(1)\nexit";

for (const [form, body, code, fix] of [
  [
    "an index",
    'say "${items[n]}"',
    "TSV043",
    `Check 'n' first, as in 'if n != null { say "\${items[n]}" }', or give a fallback, as in 'n otherwise 0'.`,
  ],
  [
    "a sum",
    'say "${n + 1}"',
    "TSV043",
    `Check 'n' first, as in 'if n != null { say "\${n + 1}" }', or give a fallback, as in '(n otherwise 0)'.`,
  ],
  [
    "a repeat count",
    'repeat n {\n        say "x"\n    }',
    "TSV011",
    "Check that 'n' is not null first, or give a fallback, as in 'n otherwise 0'.",
  ],
] as const)
  test(`an optional integer needs a check in ${form}`, () => {
    assert.deepEqual(
      worded(nullable.replace("BODY", body)),
      [
        [
          "error",
          code,
          `'n' must be checked for null before it is used here: its type is 'integer?' (line 2). ${fix}`,
          "n",
        ],
      ],
      body,
    );
  });

test("an optional integer needs a check at a typed store", () => {
  assert.deepEqual(worded(nullable.replace("BODY", "let m: integer = n")), [
    [
      "error",
      "TSV041",
      "'n' must be checked for null before it is used here: its type is 'integer?' (line 2). Check that 'n' is not null first, or give a fallback, as in 'n otherwise 0'.",
      "n",
    ],
  ]);
});

test("a null check narrows an integer in an index and a sum", () => {
  assert.deepEqual(
    codes(nullable.replace("BODY", 'if n != null {\n        say "${items[n]} ${n + 1}"\n    }')),
    [],
  );
});

test("round needs a checked optional number", () => {
  assert.deepEqual(mismatches("function f(v: number?) {\n    return round(v)\n}\nexit"), [
    [
      "TSV043",
      "'v' must be checked for null before it is used here: its type is 'number?' (line 1). Check it first: if v != null { ... }, or give a fallback: v otherwise 0",
      "v",
    ],
  ]);
});

// #850: suggest a fallback of the same type, or a placeholder if no short literal exists; once per unchecked use.
for (const [form, source, fallback, code, type, uses] of [
  [
    "addition to an unknown operand",
    "function f(n: integer?, other) {\n    return n + other\n}\nlet r = f(1, 2)\nexit",
    "0",
    "TSV043",
    "integer?",
    1,
  ],
  [
    "addition to itself",
    "function f(n: integer?) {\n    return n + n\n}\nlet r = f(1)\nexit",
    "0",
    "TSV043",
    "integer?",
    2,
  ],
  [
    // Text can join text, so only null needs checking beside an unknown operand.
    "text concatenation",
    'function f(n: string?, other) {\n    return n + other\n}\nlet r = f("a", "b")\nexit',
    '""',
    "TSV043",
    "string?",
    1,
  ],
  [
    "a timer range",
    "function f(n: range?) {\n    timer async n s\n}\nexit",
    "...",
    "TSV043",
    "range?",
    1,
  ],
] as const)
  test(`a null check suggests a fallback for ${form}`, () => {
    assert.deepEqual(
      worded(source).map(([severity, code, message]) => [severity, code, message]),
      Array.from({ length: uses }, () => [
        "error",
        code,
        `'n' must be checked for null before it is used here: its type is '${type}' (line 1). Check that 'n' is not null first, or give a fallback, as in '(n otherwise ${fallback})'.`,
      ]),
      source,
    );
  });

test("a store on an optional object names its receiver", () => {
  // At the call, `box` may have been changed by another function or file and may hold an object without 'extra': both
  // are checked when the script runs.
  assert.deepEqual(
    stated("let box = null\nbox = {}\nfunction f {\n    box.extra = 1\n}\nf()\nexit"),
    [
      ["warning", "TSV043", "box.extra"],
      ["warning", "TSV043", "box.extra"],
    ],
  );
});

test("addition of an optional boolean names the unsupported type", () => {
  assert.deepEqual(
    mismatches("function f(n: boolean?, other) {\n    return n + other\n}\nexit")[0]?.[0],
    "TSV043",
  );
  assert.match(
    mismatches("function f(n: boolean?, other) {\n    return n + other\n}\nexit")[0]?.[1] ?? "",
    /cannot combine true or false/,
  );
});

test("number times duration is a duration", () => {
  assert.deepEqual(mismatches('let pause = 2 * (1 s)\npause = "x"\nexit')[0]?.[0], "TSV041");
});

test("a media cue keeps the type of its own handle", () => {
  assert.deepEqual(
    mismatches(
      'let music = playAudio async "music.mp3" {\n    at 1 s { music = 1 }\n}\nexit',
    )[0]?.[0],
    "TSV041",
  );
});

test("a null store makes an empty or an integer list optional (V30 §12)", () => {
  for (const source of [
    "let items = []\nitems = null\nexit",
    "let items = [1]\nitems = null\nexit",
  ])
    assert.deepEqual(mismatches(source), [], source);
});

test("an error inside a stored literal is reported once", () => {
  assert.deepEqual(codes('let xs: list[integer] = [1 + "a"]\nexit'), [["TSV043", '1 + "a"']]);
});

test("an error inside a typed load default is reported once", () => {
  assert.deepEqual(codes('let level: integer = load "k", default: (1 + "x")\nexit'), [
    ["TSV043", '1 + "x"'],
  ]);
});

test("a list mixing text and numbers names the literal", () => {
  assert.deepEqual(mismatches('let values = ["Level", 2, 3.5]\nexit'), [
    [
      "TSV044",
      "This list mixes text (string) and a whole number (integer). A list holds one type. To keep both, declare a union type, as in 'let values: list[string | number] = ...'.",
      '["Level", 2, 3.5]',
    ],
  ]);
});

test("nested list and set conflicts are errors at the element of the other type", () => {
  // (ADR 0021 rule 1.1: a store of another type is the error, at that store)
  assert.deepEqual(codes('let nested = [[1], ["x"]]\nlet tags = set["a", true]\nexit'), [
    ["TSV044", '"x"'],
    ["TSV044", "true"],
  ]);
});

test("a list checks shared object properties and the type returned by a call", () => {
  assert.deepEqual(
    mismatches('let people = [{ name: 1 }, { name: "Ada" }]\nexit')[0]?.[1],
    "This list mixes objects whose property 'name' holds a whole number (integer) in one and text (string) in another. A list holds one type. Give 'name' one type in every element.",
  );
  assert.deepEqual(
    codes(
      'function pick(value) {\n    return value\n}\nlet mixed = [1, pick("x")]\nmixed.add(true)\nexit',
    ),
    [
      ["TSV044", 'pick("x")'],
      ["TSV041", "true"],
    ],
  );
});

test("a choice result has the type of its values, and an option without a written value returns itself", () => {
  assert.deepEqual(codes("let n: integer = askChoice [5, 10, 15]\nn = 2.5\nexit"), [
    ["TSV041", "2.5"],
  ]);
  assert.deepEqual(codes("let n = askChoice 5, 10\nn = 20\nexit"), []);
  assert.deepEqual(codes("let n: integer = askChoice set[5, 10]\nn = 2.5\nexit"), [
    ["TSV041", "2.5"],
  ]);
  // An empty list or set gives no buttons, so its written value is never the result.
  assert.deepEqual(codes('let n: integer = askChoice 1.5: [], 2: ["Only"]\nexit'), []);
  assert.deepEqual(codes('let n: integer = askChoice 1.5: set[], 2: ["Only"]\nexit'), []);
  assert.deepEqual(codes("let n: string = askChoice 5, 10\nexit"), [["TSV041", "askChoice 5, 10"]]);
  assert.deepEqual(codes('let n = askChoice 1: "One", 2.5: "Two"\nn = 0.5\nexit'), []);
  assert.deepEqual(codes("let d = askChoice [1 min, 90 seconds]\nd = 5\nexit"), [["TSV041", "5"]]);
  assert.deepEqual(codes('let n = askChoice [{ text: "Five", value: 5 }]\nn = "five"\nexit'), [
    ["TSV041", '"five"'],
  ]);
  assert.deepEqual(codes('let pets = ["pet", "toy"]\nlet pick = askChoice pets\npick = 3\nexit'), [
    ["TSV041", "3"],
  ]);
  assert.deepEqual(
    codes('let answer = askChoice back: "Back", "Corner"\nanswer = "other"\nexit'),
    [],
  );
  // A `null` value and an optional option keep their types.
  assert.deepEqual(
    codes('let answer: integer = askChoice [{ text: "Nothing", value: null }]\nexit'),
    [["TSV041", 'askChoice [{ text: "Nothing", value: null }]']],
  );
  assert.deepEqual(
    codes("let value: integer? = null\nlet answer = askChoice value, 5\nanswer = null\nexit"),
    [],
  );
  // A direct option is the value as it was evaluated: a later option's call does not change it.
  const fill = 'let token = null\nfunction fill {\n    token = 9\n    return "Ready"\n}\n';
  assert.deepEqual(codes(`${fill}let answer: integer? = askChoice token, fill()\nexit`), [
    ["TSV041", "askChoice token, fill()"],
  ]);
  assert.deepEqual(codes(`${fill}let answer: string? = askChoice token, fill()\nexit`), []);
  // A computed choice object returns its value or text, whose type is not known here.
  assert.deepEqual(
    codes(
      'let option = { text: "Yes" }\nlet answer: string = askChoice option, option\nlet other = askChoice [option]\nsay "${other}"\nexit',
    ),
    [],
  );
});
