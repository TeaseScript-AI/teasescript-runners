// Functions: parameters and results by their types, script variables in bodies, calls that change no other place's
// type, and an object that does not fit, which adds no properties.

import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileSource } from "../../../src/compiler.js";
import { firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";
import {
  mismatches,
  codes,
  sayTexts,
  stated,
  worded,
} from "../../helpers/type-core/type-enforcement-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("a function called before a script variable is declared is checked once the variable has its type", () => {
  // The first call skips the store; the body is checked against the variable when every script variable is typed.
  const early = (body: string, declaration: string, use: string) =>
    codes(
      `function change(active = false) {\n    if active {\n        ${body}\n    }\n}\nchange()\n${declaration}\nchange(true)\n${use}\nexit`,
    );
  assert.deepEqual(early('score = "wrong"', "let score = 1", "say score + 1"), [
    ["TSV041", '"wrong"'],
  ]);
  assert.deepEqual(early('items.add("wrong")', "let items = [1]", "say items[0] + 1"), [
    ["TSV041", '"wrong"'],
  ]);
  assert.deepEqual(early('item.value = "wrong"', "let item = { value: 1 }", "say item.value + 1"), [
    ["TSV041", '"wrong"'],
  ]);
  // A non-whole number widens the variable, so an integer-only use is reported.
  assert.deepEqual(
    early("index = index / 2", "let index = 1\nlet items = [10, 20]", "say items[index]"),
    [["TSV043", "index"]],
  );
  // A valid store runs.
  assert.deepEqual(
    sayTexts(
      "function change(active = false) {\n    if active {\n        score = 2\n    }\n}\nchange()\nlet score = 1\nchange(true)\nsay score + 1\nexit",
    ),
    ["3"],
  );
});

test("function bodies check assignments to script variables", () => {
  assert.deepEqual(
    mismatches('let count = 0\nfunction reset {\n    count = "none"\n}\nexit')[0]?.[0],
    "TSV041",
  );
});

test("function calls keep the result type of the returned values", () => {
  assert.deepEqual(codes('function name {\n    return "Ada"\n}\nlet n = name()\nn = 5\nexit'), [
    ["TSV041", "5"],
  ]);
  assert.deepEqual(
    codes(
      "function ratio(n) {\n    if n > 3 {\n        return 1\n    }\n    return 0.5\n}\nlet r = ratio(1)\nr = 2.5\nexit",
    ),
    [],
  );
  assert.deepEqual(
    codes(
      'function maybe(flag) {\n    if flag {\n        return 1\n    }\n}\nlet m = maybe(true)\nm = null\nm = "x"\nexit',
    ),
    [["TSV041", '"x"']],
  );
  assert.deepEqual(
    codes('let total = later()\nfunction later {\n    return 5\n}\ntotal = "x"\nexit'),
    [["TSV041", '"x"']],
  );
  assert.deepEqual(
    codes(
      "function fact(n: integer): integer {\n    if n <= 1 {\n        return 1\n    }\n    return n * fact(n - 1)\n}\nlet x: integer = fact(5)\nx = 2.5\nexit",
    ),
    [["TSV041", "2.5"]],
  );
  assert.deepEqual(
    codes('function make {\n    return { hp: 10 }\n}\nlet m = make()\nm.hp = "x"\nexit'),
    [["TSV041", '"x"']],
  );
  assert.deepEqual(
    codes('function pass(value) {\n    return value\n}\nlet p = pass(1)\np = "x"\nexit'),
    [["TSV041", '"x"']],
  );
});

test("a function returning text and a whole number needs a union result", () => {
  assert.deepEqual(
    mismatches(
      'function pick(n) {\n    if n > 3 {\n        return "big"\n    }\n    return 1\n}\nexit',
    ),
    [
      [
        "TSV044",
        "'pick' returns a whole number (integer) here, but text (string) on line 3. To return both, declare the result type, as in 'function pick(...): string | integer'.",
        "1",
      ],
    ],
  );
});

// V30 §12, #831: variables that only ever hold null make the list result nullable.
const info = (rest: string, other = "return [1]") =>
  `let kindA = null\nlet kindB = null\nfunction info(type) {\n    let typeout = null\n    if type == 0 {\n        typeout = kindA\n    } else {\n        typeout = kindB\n    }\n    if type == 0 {\n        return typeout\n    }\n    ${other}\n}\n${rest}\nexit`;

const unknownA = (value: string) =>
  info(
    `function assign(value) {\n    kindA = value\n}\nassign(${value})\nlet r: list[integer]? = info(0)\nsay "\${r}"`,
  );

test("a return of a variable that held only null decides no result type, also when several such variables reach it", () => {
  assert.deepEqual(sayTexts(info('say "${info(0)}"\nsay "${info(1)}"')), ["null", "1"]);
  assert.deepEqual(sayTexts(unknownA("[2]")), ["2"]);
});

test("reading the length of a nullable function result needs a check", () => {
  assert.deepEqual(codes(info('let r = info(1)\nsay "${r.length}"')), [["TSV043", "r.length"]]);
});

test("a checked nullable result still has the element type of the returned list", () => {
  assert.deepEqual(
    codes(
      info(
        'let r = info(1)\nif r != null {\n    say "${r.length}"\n}\nlet n: list[integer]? = info(0)\nlet s: list[string]? = info(1)',
      ),
    ),
    [["TSV041", "info(1)"]],
  );
});

test("a value stored through a parameter decides the nullable result, so a return of another type is the error", () => {
  // (V30 §11, ADR 0021 rules 1.1, 1.5: `assign("s")` makes `kindA` text, so `info` returns text first; the later list
  // return is the error, and the written `list[integer]?` cannot take the text result)
  assert.deepEqual(stated(unknownA('"s"')), [
    ["error", "TSV044", "[1]"],
    ["error", "TSV041", "info(0)"],
  ]);
});

const mixed = 'if type == 1 {\n        return [1]\n    }\n    return "x"';

test("a mixed return names the first non-null result", () => {
  assert.deepEqual(mismatches(info("", mixed)), [
    [
      "TSV044",
      "'info' returns text (string) here, but a list (list[integer]) on line 14. To return both, declare the result type, as in 'function info(...): list[integer] | string | null'.",
      '"x"',
    ],
  ]);
});

const assign = 'function assign(value) {\n    kindA = value\n}\nassign("s")';
const wrapped = (wrap: string) => {
  const value = (inner: string) => wrap.replace("%", inner);
  return info(
    assign,
    `if type == 1 {\n        return ${value("1")}\n    }\n    return ${value('"x"')}`,
  ).replace("return typeout", `return ${value("typeout")}`);
};

test("a scalar return conflicts beside an assigned null variable", () => {
  assert.deepEqual(codes(wrapped("%")), [["TSV044", '"x"']]);
});

test("an object return conflicts beside an assigned null variable", () => {
  assert.deepEqual(codes(wrapped("{ t: % }")), [["TSV044", '{ t: "x" }']]);
});

test("a list return conflicts beside an assigned null variable", () => {
  assert.deepEqual(mismatches(wrapped("[%]")), [
    [
      "TSV044",
      "'info' returns a list (list[string]) here, but a list (list[integer]) on line 14. To return both, declare the result type, as in 'function info(...): list[integer?] | list[string]'.",
      '["x"]',
    ],
  ]);
});

test("a mixed return conflicts with one assigned variable on both paths", () => {
  assert.deepEqual(codes(info(assign, mixed).replace("typeout = kindB", "typeout = kindA")), [
    ["TSV044", '"x"'],
  ]);
});

test("a returned union must also fit a list of unknown elements", () => {
  assert.deepEqual(
    codes(
      "function f(n: integer, p, q: list[integer] | string) {\n    if n == 0 {\n        return [p]\n    }\n    if n == 1 {\n        return [1]\n    }\n    return q\n}\nexit",
    ),
    [["TSV044", "q"]],
  );
});

test("a fractional argument beside a whole-number default makes the parameter a number (V30 §11)", () => {
  assert.deepEqual(
    mismatches('function shout(times = 1) {\n    say "${times}"\n}\nshout(0.5)\nexit'),
    [],
  );
});

test("a named argument of another type than an unwritten parameter's default fits, a typed positional one does not (V30 §11)", () => {
  assert.deepEqual(
    codes(
      'function greet(name: string, polite = true) {\n    say name\n}\ngreet("Ada", polite: "yes")\ngreet(5)\nexit',
    ),
    [["TSV041", "5"]],
  );
});

test("a host value joined into the list a parameter of a function called once holds is checked at the join, its warning naming the call (V30 §11)", () => {
  // The call types `xs` as its argument's list of whole numbers; text stops the script at the join, before the wait.
  const source =
    "function f(xs) {\n    xs += [h]\n    wait 1 s\n    return xs\n}\nlet l = [1]\nsay f(l), instant\nexit";
  const { diagnostics, plan } = compileSource(source, { globals: ["h"] });
  assert.deepEqual(
    diagnostics.map((d) => [
      d.severity,
      d.code,
      source.slice(d.span.start.offset, d.span.end.offset),
    ]),
    [["warning", "TSV041", "h"]],
  );
  assert.match(
    diagnostics[0]!.message,
    /The calls on line 7 are checked here when the script runs\.$/,
  );
  const played = firstStop(plan!, { globals: { h: "fox" } });
  assert.equal(played.session.view().failure?.code, "TSR058");
  assert.deepEqual(saidTexts(played.events), []);
});

test("annotated parameters and results are checked", () => {
  assert.deepEqual(codes('function f(count: integer = "x") {\n    say "${count}"\n}\nexit'), [
    ["TSV041", '"x"'],
  ]);
  assert.deepEqual(
    mismatches('function half(n: integer): integer {\n    return n / 2\n}\nsay "${half(4)}"\nexit'),
    [
      [
        "TSV041",
        "'half' returns integer, so it cannot return a number. Round it with floor(...), round(...), or ceil(...).",
        "n / 2",
      ],
    ],
  );
  assert.deepEqual(
    codes("function f: integer {\n    while true {\n        return 1\n    }\n}\nexit"),
    [],
  );
  assert.deepEqual(
    codes('function greet(name = null) {\n    say "Hi"\n}\ngreet("Ada")\ngreet(5)\nexit'),
    [],
  );
});

test("an integer function with a conditional return can reach its end", () => {
  assert.deepEqual(
    mismatches("function f: integer {\n    if chance(50) {\n        return 1\n    }\n}\nexit"),
    [
      [
        "TSV041",
        "'f' returns integer, but it can end without returning a value. Add a 'return' at the end. To allow null, declare the result as 'integer?'.",
        "f",
      ],
    ],
  );
});

test("a bare return supplies no integer result", () => {
  assert.deepEqual(codes("function g: integer {\n    return\n}\nexit"), [["TSV041", "return"]]);
});

test("calls with different record property types and a typed result store", () => {
  // #2768: `get` is called from more than one place, so its property read, and the result stored into `b`'s
  // written type, are checked when the script runs.
  assert.deepEqual(
    stated(
      'function get(record = {}) {\n    return record.item\n}\nlet a = get({ item: 1 })\nget({ item: "x" })\nlet b: string = get({ item: 1 })\nexit',
    ),
    [
      ["warning", "TSV043", "record.item"],
      ["warning", "TSV041", "get({ item: 1 })"],
      ["warning", "TSV041", "get({ item: 1 })"],
    ],
  );
});

test("a result from a parameter or an integer reaches a text store", () => {
  // #2768: the result may be the whole number, so the store checks it when the script runs.
  assert.deepEqual(
    stated(
      'function f(value) {\n    if chance(50) {\n        return 1\n    }\n    return value\n}\nlet a: string = f("x")\nexit',
    ),
    [["warning", "TSV041", 'f("x")']],
  );
});

test("a recursive call keeps the declared result type", () => {
  assert.deepEqual(
    codes(
      'function f(n: integer): string {\n    if n == 0 {\n        return "x"\n    }\n    return f(n - 1) + 1\n}\nlet a = f(1)\nexit',
    ),
    [["TSV043", "f(n - 1) + 1"]],
  );
});

test("a loop that certainly runs, or ends only through a return, ends the function", () => {
  for (const [body, expected] of [
    ["repeat 1 {\n        return 1\n    }", []],
    ["for n in [1] {\n        return n\n    }", []],
    ["for n in 1..=3 {\n        return n\n    }", []],
    // The `break` after the `return` never runs.
    ["while true {\n        return 1\n        break\n    }", [["warning", "TSV065", "break"]]],
  ] as const) {
    const source = `function f: integer {\n    ${body}\n}\nlet a = f()\nexit`;
    assert.deepEqual(
      compileSource(source).diagnostics.map(({ severity, code, span }) => [
        severity,
        code,
        source.slice(span.start.offset, span.end.offset),
      ]),
      expected,
      body,
    );
  }
});

test("a repeat with an unknown count can reach the end of a typed function", () => {
  assert.deepEqual(
    codes("function f(n): integer {\n    repeat n {\n        return 1\n    }\n}\nexit"),
    [["TSV041", "f"]],
  );
});

test("an object that does not fit adds no properties, and annotated functions run", () => {
  assert.deepEqual(codes('let x = { a: 1 }\nx = { b: true, a: "x" }\nx.b = 1\nexit'), [
    ["TSV043", "{ a: 1 }"],
    ["TSV041", '"x"'],
  ]);
  assert.deepEqual(
    sayTexts(
      'function scale(value: number, by: integer = 2): number {\n    return value * by\n}\nsay "${scale(1.5)} ${scale(1, by: 3)}"\nexit',
    ),
    ["3 3"],
  );
});

/** Whether `source` gives V30's error for a store of `property` into an object whose literal lacks it. */
const addsProperty = (source: string, property: string): boolean =>
  worded(source).some(
    ([severity, code, message]) =>
      severity === "error" && code === "TSV043" && message.includes(`no property '${property}'`),
  );

test("a store of a property no element of a stored list has is the error, whatever a function returns", () => {
  // (V30 §15: "A read or store … is a compile error when every receiver it can reach lacks the property"; ADR 0021
  // rule 1.4: "A store that would add a property is a compile error". A returned `{ c: true }` is a copy, never an
  // element of `objs`)
  assert.ok(
    addsProperty(
      "let objs = [{ a: 1 }, { b: 1 }]\nfunction f(flag) {\n    if flag {\n        return objs[0]\n    }\n    return { c: true }\n}\nlet result = f(true)\nobjs[0].c = 1\nexit",
      "c",
    ),
  );
});

test("identical calls see the same parameter property type", () => {
  assert.deepEqual(
    codes("function f(obj = {}) {\n    obj.flag = true\n}\nf({ flag: 1 })\nf({ flag: 1 })\nexit"),
    [
      ["TSV041", "1"],
      ["TSV041", "1"],
    ],
  );
});

test("a conditional property store checks the argument", () => {
  assert.deepEqual(
    codes(
      'function f(opts = { a: 1 }, flag = false) {\n    if flag {\n        opts.b = "x"\n    }\n    let s: string = opts.b\n    return s\n}\nlet given = { a: 2, b: 5 }\nf(given)\nexit',
    ),
    [["TSV041", "given"]],
  );
});

test("a return with a conflicting property adds nothing to the result", () => {
  // (V30 §12, §17: the store of another type is the error, at its value; V30 §15 warns at `r.b`, which one return
  // lacks; the second warning there is #6705's)
  assert.deepEqual(
    codes(
      'function f(n) {\n    if n > 1 {\n        return { a: 1 }\n    }\n    if n > 2 {\n        return { b: "x", a: "s" }\n    }\n    return { a: 2, b: 3 }\n}\nlet r = f(1)\nlet s: integer = r.b\nexit',
    ),
    [
      ["TSV041", '"s"'],
      ["TSV041", "r.b"],
      ["TSV043", "r.b"],
    ],
  );
});

for (const empty of ["[]", "set[]"])
  test(`a copy of ${empty} that has seen null can take null`, () => {
    assert.deepEqual(
      codes(`let a = ${empty}\na.add(null)\nlet b = a\nb.add(1)\nb.add(null)\nexit`),
      [],
      empty,
    );
  });

// ADR 0021 rule 1.2: a conversion copies the elements and their type, including a first null.
// Later stores change the two collections independently.
const conversions = [
  ["[]", "toSet", "[1]", "[null, 2]"],
  ["set[]", "toList", "set[1]", "[null, 2, null]"],
] as const;
for (const [empty, convert, , nullFirst] of conversions) {
  for (const [first, stores] of [
    ["source", 'a.add(1)\nb.add("x")'],
    ["copy", 'b.add("x")\na.add(1)'],
  ])
    // (V30 §12, ADR 0021 rule 1.3: a copy of an empty list carries no element type, so each takes its own)
    test(`${convert}'s copy of an empty collection takes its own type when the ${first} gets an element first`, () => {
      assert.deepEqual(
        mismatches(`let a = ${empty}\nlet b = a.${convert}()\n${stores}\nexit`),
        [],
        stores,
      );
    });
  test(`${convert} preserves a first null`, () => {
    assert.deepEqual(
      sayTexts(
        `let a = ${empty}\na.add(null)\nlet b = a.${convert}()\na.add(1)\nb.add(2)\nb.add(null)\nsay b\nexit`,
      ),
      [nullFirst],
    );
  });
}

test("a timer can fill a list before its conversion to a set", () => {
  assert.deepEqual(
    codes(
      'let a = []\ntimer async 1 s { a.add(1) }\nwait 2 s\nlet b = a.toSet()\nb.add("x")\nexit',
    ),
    [["TSV041", '"x"']],
  );
});

const copiedFrom = (message: string) => /'\w+' was copied from '(\w+)'/u.exec(message)?.[1] ?? null;
const copyNotes = (source: string) =>
  mismatches(source).map(([code, message, text]) => [code, copiedFrom(message), text]);

// (V30 §12, ADR 0021 rule 1.3: `a[0]` is empty when it is copied, so the copy takes its own type)
for (const copy of ["let b = a[0]", "let b = first()", "let b = { n: a[0] }.n"])
  test(`a copy of an empty list by ${copy} takes its own type`, () => {
    assert.deepEqual(
      copyNotes(
        `let a = [[]]\nfunction first {\n    return a[0]\n}\n${copy}\na[0].add(1)\nb.add("x")\nexit`,
      ),
      [],
      copy,
    );
  });

// (V30 §12, ADR 0021 rule 1.3: `a` is empty when it is copied, so what is added to the copy meets its own type)
for (const [form, store] of [
  ["literal", 'b.add({ n: "x" })'],
  ["variable", 'let c = { n: "x" }\nb.add(c)'],
  ["join", 'b += [{ n: "x" }]'],
] as const)
  test(`an object added by ${form} to a copy of an empty list takes the copy's own type`, () => {
    assert.deepEqual(
      copyNotes(`let a = []\nlet b = a\na.add({ n: 1 })\n${store}\nexit`),
      [],
      store,
    );
  });

test("copies retain decided element types and independent stores name no copy source", () => {
  for (const [empty, convert, decided] of conversions) {
    assert.deepEqual(
      sayTexts(`let a = ${empty}\nlet b = a.${convert}()\na.add(1)\nb.add(2)\nsay a\nsay b\nexit`),
      ["[1]", "[2]"],
      convert,
    );
    assert.deepEqual(codes(`let a = ${decided}\nlet b = a.${convert}()\nb.add("x")\nexit`), [
      ["TSV041", '"x"'],
    ]);
  }
  assert.deepEqual(copyNotes('let a = 1\nlet b = a\nb = 0.5\nb = "x"\nexit'), [
    ["TSV041", null, '"x"'],
  ]);
});

test("a property set after copying a list names no copy source", () => {
  assert.deepEqual(
    worded('let a = []\nlet b = a\na.add({ n: 1, m: null })\nb[0].m = "x"\nb[0].m = 2\nexit').map(
      ([severity, code, message, text]) => [severity, code, copiedFrom(message), text],
    ),
    [["error", "TSV041", null, "2"]],
  );
});

// (V30 §12, ADR 0021 rule 1.3: `b` and then `a` copy an empty list, so each takes its own type)
test("a copy cycle of empty lists rejects only the add its own type does not take", () => {
  const source = 'let a = []\nlet b = a\na = b\na.add(1)\nb.add("x")\na.add(true)\nexit';
  assert.deepEqual(
    worded(source).map(([severity, code, message, text]) => [
      severity,
      code,
      copiedFrom(message),
      text,
    ]),
    [["error", "TSV041", null, "true"]],
  );
});

for (const [setup, read, write] of [
  ["let given = {}", "given", "given.flag = 1"],
  ["let given = {}", "(given)", "given.flag = 1"],
  ["let given = { nest: {} }", "given.nest", "given.nest.flag = 1"],
  ["let given = [{}]", "given[0]", "given[0].flag = 1"],
  ["", "local", "local.flag = 1"],
])
  test(`a store of a property the literal of ${read} lacks is the error, also beside a return of it`, () => {
    // (V30 §15 and ADR 0021 rule 1.4, as above: `{}` declares no `flag`)
    assert.ok(
      addsProperty(
        `${setup}\nfunction f(flag = false) {\n    let local = {}\n    if flag {\n        return ${read}\n    }\n    ${write}\n    return { flag: true }\n}\nsay f(true)\nsay f(false)\nexit`,
        "flag",
      ),
      read,
    );
  });

test("a returned object must match the property type of an earlier return", () => {
  // (V30 §12, §17: a store of another type, at its value)
  assert.deepEqual(
    codes(
      "let given = { flag: 1 }\nfunction f(flag = false) {\n    if flag {\n        return given\n    }\n    return { flag: true }\n}\nlet result = f(true)\nexit",
    ),
    [["TSV041", "true"]],
  );
});

test("a store in a function body adds no property to an argument's object (V30 §15)", () => {
  // #2768: the store through the untyped parameter, whose every receiver lacks 'flag', gets only a warning; #6398: the
  // say warns again for that property.
  assert.deepEqual(
    stated(
      'let given = {}\nfunction fill {\n    given.flag = 1\n    return 0\n}\nlet holder = { given: {} }\nlet row = [{}]\nfunction f(obj = {}, n = 0) {\n    obj.flag = true\n    given.flag = 1\n    holder.given.flag = 1\n    row[0].flag = 1\n    return obj.flag\n}\nsay "${f(given)}"\nexit',
    ),
    [
      ["error", "TSV043", "{}"],
      ["error", "TSV043", "{}"],
      ["error", "TSV043", "{}"],
      ["error", "TSV043", "{}"],
      ["warning", "TSV043", "obj.flag"],
      ["warning", "TSV042", "f(given)"],
    ],
  );
});

// A converted collection is a copy with its source's element type when it is evaluated: an element added before must
// fit a written parameter type, while a copy of an empty collection carries none and a default does not type the
// parameter (ADR 0021 rules 1.3 and 1.5).
const converted = [
  ["[]", "toSet", "set[string]", 'set["s"]'],
  ["set[]", "toList", "list[string]", '["s"]'],
] as const;
const convertedCalls = (empty: string, typed: string, texts: string) =>
  `let a = ${empty}\nfunction fill {\n    a.add(1)\n    return 0\n}\nfunction f(items: ${typed}, n = 0) {\n    return items.length\n}\nfunction g(obj = { items: ${texts}, tick: 0 }) {\n    return obj.items.length\n}\n`;

test("a converted collection, a call reached from a default and a literal argument are checked against the declared parameter type", () => {
  for (const [empty, convert, typed, texts] of converted)
    assert.deepEqual(
      stated(`${convertedCalls(empty, typed, texts)}a.add(1)\nlet count = f(a.${convert}())\nexit`),
      [["error", "TSV041", `a.${convert}()`]],
      convert,
    );
  // A call reached while the function's defaults are checked waits for its parameters too.
  assert.deepEqual(
    stated(
      'function f(n: integer = seed(false)): integer {\n    return n\n}\nfunction seed(recurse = false): integer {\n    if recurse {\n        return f("bad")\n    }\n    return 0\n}\nlet result = f()\nexit',
    ),
    [["error", "TSV041", '"bad"']],
  );
  // A declared element type decides a literal argument also when the call checks the body first.
  assert.deepEqual(
    stated('function f(values: list[integer]) {\n    say "x"\n}\nf([1, "a"])\nexit'),
    [["error", "TSV041", '"a"']],
  );
});

test("a conversion copies an empty collection before a later argument adds to it, and a default does not type the parameter", () => {
  for (const [empty, convert, typed, texts] of converted) {
    const call = `a.${convert}()`;
    for (const tail of [
      `say "\${f(${call}, fill())}"`,
      `say "\${g({ items: ${call}, tick: fill() })}"`,
      `a.add(1)\nlet count = g({ items: ${call}, tick: 0 })`,
    ])
      assert.deepEqual(stated(`${convertedCalls(empty, typed, texts)}${tail}\nexit`), [], tail);
  }
});

test("a property the argument already has when it is evaluated must fit the body's store", () => {
  assert.deepEqual(
    stated(
      "let given = { flag: 1 }\nfunction f(obj = { nest: { flag: false } }) {\n    obj.nest.flag = true\n}\nf({ nest: given })\nexit",
    ),
    [["error", "TSV041", "given"]],
  );
});

test("a call made inside the body is checked once the body is complete", () => {
  assert.deepEqual(
    stated(
      "function f(obj = { flag: false }, n = 0): boolean {\n    if n == 0 {\n        return f({ flag: 1 }, 1)\n    }\n    obj.flag = true\n    return obj.flag\n}\nlet result = f()\nexit",
    ),
    [["error", "TSV041", "1"]],
  );
});

test("a call made inside the body through another function is checked once the body is complete", () => {
  assert.deepEqual(
    stated(
      "function f(obj = { flag: false }, n = 0): boolean {\n    if n == 0 {\n        return g()\n    }\n    obj.flag = true\n    return obj.flag\n}\nfunction g: boolean {\n    return f({ flag: 1 }, 1)\n}\nlet result = f()\nexit",
    ),
    [["error", "TSV041", "1"]],
  );
});

test("a mixed list passed to a parameter without a written type is the literal's own error, once", () => {
  assert.deepEqual(
    stated(
      'function f(obj = { items: [0] }, n = 0): boolean {\n    if n == 0 {\n        return f({ items: [1, "a"] }, 1)\n    }\n    obj.items = [1]\n    return true\n}\nf()\nexit',
    ),
    [["error", "TSV044", '"a"']],
  );
});

test("a list literal of a call's whole number beside an object is the error at the object", () => {
  // (ADR 0021 rule 1.3: "Elements of different types are an error"; the call returns its argument's type, rule 1.5)
  assert.deepEqual(
    stated("function mark(x) {\n    return x\n}\nlet output = [mark(1), { n: 2 }]\nexit"),
    [["error", "TSV044", "{ n: 2 }"]],
  );
});

test("a loop that may end through continue can still reach the function's end", () => {
  for (const loop of [
    "repeat 1 {\n        continue\n    }",
    "for n in [1] {\n        continue\n    }",
  ])
    assert.deepEqual(codes(`function f: integer {\n    ${loop}\n}\nlet a: integer = f()\nexit`), [
      ["TSV041", "f"],
    ]);
});
