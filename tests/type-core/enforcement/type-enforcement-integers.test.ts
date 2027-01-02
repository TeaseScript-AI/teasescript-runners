// Whole numbers and numbers: an integer widens to number, never the reverse, and integer-only uses take whole-number
// values.

import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileSource } from "../../../src/compiler.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";
import {
  mismatches,
  codes,
  sayTexts,
  stated,
  worded,
} from "../../helpers/type-core/type-enforcement-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("integer values widen to number, but not the reverse", () => {
  assert.deepEqual(
    mismatches("let ratio: number = 3\nratio = 2\nratio = ratio / 4\nratio += 1\nexit"),
    [],
  );
  // #6410: both messages omit the alternative of declaring count as number.
  assert.deepEqual(mismatches("let count: integer = 10\ncount = count / 4\nexit"), [
    [
      "TSV041",
      "'count' is declared as a whole number (integer), so it cannot take a number. Round the number with the floor, round or ceil function first.",
      "count / 4",
    ],
  ]);
  assert.deepEqual(mismatches("let count: integer = 2.5\nexit"), [
    [
      "TSV041",
      "'count' is declared as a whole number (integer), so it cannot take a number. Round the number with the floor, round or ceil function first.",
      "2.5",
    ],
  ]);
});

test("a fractional store widens an inferred integer across assignments and expressions", () => {
  assert.deepEqual(sayTexts("let speed = 1\nspeed = speed * 1.5\nsay speed\nexit"), ["1.5"]);
  assert.deepEqual(sayTexts("let total = 0\ntotal += 0.5\nsay total\nexit"), ["0.5"]);
  assert.deepEqual(
    sayTexts('let items = ["a", "b"]\nlet count = 0\ncount += 1\nsay items[count]\nexit'),
    ["b"],
  );
  // The variable is a number everywhere, also before the assignment, so an integer-only use names that assignment.
  assert.deepEqual(mismatches("let items = [1, 2]\nlet i = 0\nsay items[i]\ni = i / 2\nexit"), [
    [
      "TSV043",
      "A list index must be a whole number (integer), but 'i' is a number that can have decimals. 'i' is a number because line 4 can store a non-whole number in it. Round the number with the floor, round or ceil function first.",
      "i",
    ],
  ]);
  for (const [source, use, code] of [
    ["let items = [1, 2]\nlet i = 1\ni = i * 0.5\nlet x = items.removeAt(i)\nexit", "i", "TSV043"],
    ['let n = 2\nn = n / 2\nrepeat n {\n    say "x"\n}\nexit', "n", "TSV011"],
    ["let items = [1]\nlet x = null\nx = 0\nx = 0.5\nsay items[x]\nexit", "x", "TSV043"],
    ["let items = [1]\nfor i in [0] {\n    i = i / 2\n    say items[i]\n}\nexit", "i", "TSV043"],
  ] as const)
    assert.deepEqual(codes(source), [[code, use]], source);
  // A variable that takes another widened variable widens too, wherever the assignment is checked.
  assert.deepEqual(codes("let b = 0\nlet a = 1\na = a / 2\nb = a\nlet k: integer = b\nexit"), [
    ["TSV041", "b"],
  ]);
  assert.deepEqual(
    codes(
      "let a = 1\nlet b = 2\nlet both = [a, b, 1]\nboth.add(a + b)\nlet c: integer = both.first\nexit",
    ),
    [],
  );
  // Each level calls the previous one twice. Compiling the chain need not expand every call.
  const calls = Array.from(
    { length: 24 },
    (_, index) => `function f${index + 1} {\n    return f${index}() + f${index}()\n}`,
  );
  assert.deepEqual(
    codes(`let v = 0\nfunction f0 {\n    return v\n}\n${calls.join("\n")}\nexit`),
    [],
  );
  const nullFirst =
    "let items = [10, 20]\nlet first: integer? = 0\nlet i = null\ni = first\ni = 0.5\n";
  assert.deepEqual(codes(`${nullFirst}say items[i]\nexit`), [["TSV043", "i"]]);
  assert.deepEqual(codes(`${nullFirst}let strict: integer? = i\nexit`), [["TSV041", "i"]]);
  assert.deepEqual(
    sayTexts(
      "function half(times = 1) {\n    times = times / 2\n    return times\n}\nsay half(3)\nsay half(2.5)\nexit",
    ),
    ["1.5", "1.25"],
  );
});

test("a later multiplication widens a variable read into an integer", () => {
  assert.deepEqual(
    mismatches("let speed = 1\nlet steps: integer = speed\nspeed = speed * 1.5\nexit"),
    [
      [
        "TSV041",
        "'steps' is declared as integer, so it cannot start as a number. 'speed' is a number because line 3 can store a non-whole number in it. Round it with floor(...), round(...), or ceil(...), or put the type before '=' in the declaration, as in ': number'.",
        "speed",
      ],
    ],
  );
});

test("a store in a function widens an earlier read", () => {
  assert.deepEqual(
    codes(
      "let speed = 1\nlet k: integer = speed\nfunction faster {\n    speed = speed * 1.5\n}\nfaster()\nexit",
    ),
    [["TSV041", "speed"]],
  );
});

const names = Array.from({ length: 2_000 }, (_, index) => `v${index}`);
const declarations = names.map((name) => `let ${name} = 0`).join("\n");

const functions = names.map((name) => `function read_${name} {\n    return [${name}]\n}`);
function chains(copy: (name: string) => string): string[] {
  const copies = names.slice(1).map((name, index) => `${names[index]} = ${copy(name)}`);
  return [copies, [...copies].reverse()].map(
    (order) =>
      `${declarations}\n${functions.join("\n")}\n${order.join("\n")}\nv1999 = 0.5\nlet k: integer = v0\nexit`,
  );
}

test("a chain of function results widens its first variable in either order", () => {
  // #6639: a read through a function still gets a warning.
  for (const source of chains((name) => `read_${name}().first`))
    assert.deepEqual(
      compileSource(source).diagnostics.map(({ severity, code, span }) => [
        severity,
        code,
        source.slice(span.start.offset, span.end.offset),
      ]),
      [["warning", "TSV041", "v0"]],
    );
});

test("an unannotated integer variable is a number when one of its assignments can store a non-whole number", () => {
  for (const copy of [
    (name: string) => `${name} + 1`,
    (name: string) => `askChoice ${name}, 1`,
    (name: string) => `{ n: ${name} }.n`,
    (name: string) => `[${name}].removeFirst()`,
  ]) {
    for (const source of chains(copy))
      assert.deepEqual(codes(source), [["TSV041", "v0"]], copy("v"));
  }
  // The changing summand comes after all the stable ones.
  const stable = Array.from({ length: 16 }, (_, index) => `s${index}`);
  const sums = names
    .slice(1, 500)
    .map((name, index) => `${names[index]} = ${[...stable, name].join(" + ")}`);
  assert.deepEqual(
    codes(
      `${declarations}\n${stable.map((name) => `let ${name} = 0`).join("\n")}\n${sums.join("\n")}\nv499 = 0.5\nlet k: integer = v0\nexit`,
    ),
    [["TSV041", "v0"]],
  );
  // A chain of initializers also carries the fractional store back to v0.
  const firsts = names.slice(1).map((name, index) => `let first_${names[index]} = ${name}`);
  const fromFirsts = names.slice(1).map((_, index) => `${names[index]} = first_${names[index]}`);
  assert.deepEqual(
    codes(
      `${declarations}\n${firsts.join("\n")}\n${fromFirsts.reverse().join("\n")}\nv1999 = 0.5\nlet k: integer = v0\nexit`,
    ),
    [["TSV041", "v0"]],
  );
});

test("messages for arithmetic on a variable and a literal agree but for the expression they show", () => {
  const variable = worded("let a = 1\nlet s: string = a + 1\nexit");
  const literal = worded("let s: string = 1 + 1\nexit");
  assert.deepEqual(
    [variable, literal].map((found) => found.map(([severity, code]) => [severity, code])),
    [[["error", "TSV041"]], [["error", "TSV041"]]],
  );
  assert.equal(variable[0]![2].replaceAll("a + 1", "1 + 1"), literal[0]![2]);
});

test("an index through arithmetic names the later widening store", () => {
  assert.deepEqual(
    mismatches("let items = [10, 20]\nlet i = 0\nsay items[i + 1]\ni = 0.5\nexit")[0]?.[1],
    "A list index must be a whole number (integer), but this is a number. 'i' is a number because line 4 can store a non-whole number in it. Round it with floor(...), round(...), or ceil(...).",
  );
});

test("a fractional argument beside an integer default and a direct return makes the parameter a number (V30 §11)", () => {
  assert.deepEqual(codes("function f(times = 1) {\n    return times\n}\nlet r = f(2.5)\nexit"), []);
});

test("elements and properties of an unannotated variable widen to number like the variable", () => {
  for (const [source, said] of [
    ["let prices = [1, 2]\nprices.add(2.5)\nsay prices\nexit", "[1, 2, 2.5]"],
    ["let marks = set[1]\nmarks.add(0.5)\nsay marks\nexit", "[1, 0.5]"],
    ["let hero = { score: 0 }\nhero.score = 2.5\nsay hero\nexit", "{ score: 2.5 }"],
    ["let hero = { score: 0 }\nhero.score += 0.5\nsay hero\nexit", "{ score: 0.5 }"],
    ["let xs = []\nxs.add(1)\nxs[0] = 0.5\nsay xs\nexit", "[0.5]"],
    ["let rows = [{ n: 1 }]\nrows.first.n = 1.5\nsay rows\nexit", "[{ n: 1.5 }]"],
    ["let p = { bonus: 0 }\np.bonus = 1\np = { bonus: 1.5 }\nsay p\nexit", "{ bonus: 1.5 }"],
  ] as const)
    assert.deepEqual(sayTexts(source), [said], source);
  // The widened type holds everywhere, so an integer-only use before the assignment is an error.
  assert.deepEqual(
    stated(
      'let prices = [1, 2]\nlet items = ["a", "b"]\nsay items[prices[0]]\nprices.add(2.5)\nexit',
    ),
    [["error", "TSV043", "prices[0]"]],
  );
  // A value that is not a literal widens what it is stored in as well.
  assert.deepEqual(sayTexts("let p = { n: 1 }\nlet q = { n: 1.5 }\np = q\nsay p.n\nexit"), ["1.5"]);
  assert.deepEqual(sayTexts("let p = [1]\nlet q = [1.5]\np = q\nsay p\nexit"), ["[1.5]"]);
  // A part read under a test that keeps it whole does not widen what stores it.
  assert.deepEqual(
    stated(
      "let p = [1]\nlet k = { n: 0 }\nif p is list[integer] {\n    k.n = p.first\n}\nlet strict: integer = k.n\np.add(1.5)\nexit",
    ),
    [],
  );
  // Also where the elements may be null: a whole copy or one element stays whole.
  for (const [copy, check] of [
    ["q = p", "let k: list[integer?] = q"],
    ["r.n = p.first", "let k: integer? = r.n"],
  ] as const)
    assert.deepEqual(
      stated(
        `let p = [null, 1]\nlet q = [null]\nlet r = { n: null }\nif p is list[integer?] {\n    ${copy}\n}\n${check}\np.add(1.5)\nexit`,
      ),
      [],
      copy,
    );
  // A declared integer collection stays strict, and a copy widens on its own.
  assert.deepEqual(stated("let prices: list[integer] = [1]\nprices.add(2.5)\nexit"), [
    ["error", "TSV041", "2.5"],
  ]);
  assert.deepEqual(stated("let ids: set[integer] = set[1]\nids.add(2.5)\nexit"), [
    ["error", "TSV041", "2.5"],
  ]);
  assert.deepEqual(
    stated("let a = [1]\nlet b = a\nb.add(1.5)\nlet k: list[integer] = a\nexit"),
    [],
  );
});

test("a write that widens a narrowed list ends what the test knew about its elements", () => {
  assert.deepEqual(
    stated(
      'let names = ["a", "b"]\nlet p = [1]\nif p is list[integer] {\n    p.add(1.5)\n    say names[p.last]\n}\nexit',
    ),
    [["error", "TSV043", "p.last"]],
  );
});

test("an add to a list in an object property widens its elements to number", () => {
  assert.deepEqual(sayTexts("let game = { scores: [1] }\ngame.scores.add(1.5)\nsay game\nexit"), [
    "{ scores: [1, 1.5] }",
  ]);
});

test("an add to a list parameter widens what its default and its argument hold", () => {
  assert.deepEqual(
    sayTexts(
      "function f(items = [1]) {\n    items.add(1.5)\n    return items\n}\nsay f([2.5])\nexit",
    ),
    ["[2.5, 1.5]"],
  );
});

test("a property read into an integer before the store that widens it is an error", () => {
  assert.deepEqual(
    codes("let hero = { score: 0 }\nlet k: integer = hero.score\nhero.score = 2.5\nexit"),
    [["TSV041", "hero.score"]],
  );
});

test("a property that storing a whole object adds is a number before the store that widens it", () => {
  assert.deepEqual(
    codes(
      "let record = { a: 1 }\nlet other = { a: 1, b: 2 }\nrecord = other\nlet k: integer = record.b\nrecord.b = 1.5\nexit",
    ),
    [["TSV041", "record.b"]],
  );
});

test("a chain of properties widens in one more check", () => {
  const parts = Array.from({ length: 1_000 }, (_, index) => `let v${index} = { n: 0 }`);
  const links = Array.from({ length: 999 }, (_, index) => `v${index}.n = v${index + 1}.n + 1`);
  assert.deepEqual(
    codes(
      `${parts.join("\n")}\n${links.reverse().join("\n")}\nv999.n = 0.5\nlet k: integer = v0.n\nexit`,
    ),
    [["TSV041", "v0.n"]],
  );
});

test("a chain of whole collections copied into each other widens in one more check", () => {
  const lists = Array.from({ length: 800 }, (_, index) => `let c${index} = [1]`);
  const copies = Array.from({ length: 799 }, (_, index) => `c${index} = c${index + 1}`);
  assert.deepEqual(
    codes(
      `${lists.join("\n")}\n${copies.join("\n")}\nc799 = [1.5]\nlet k: list[integer] = c0\nexit`,
    ),
    [["TSV041", "c0"]],
  );
});

test("a number test on elements that may be null keeps a whole copy widening", () => {
  assert.deepEqual(
    codes(
      "let p = [null, 1]\nlet q = [null]\nlet r = { n: null }\nif p is list[number?] {\n    q = p\n}\nlet k: list[integer?] = q\np.add(1.5)\nexit",
    ),
    [
      ["TSV046", "p is list[number?]"],
      ["TSV041", "q"],
    ],
  );
});

test("a widened copy never changes an optional parameter's original", () => {
  assert.deepEqual(
    codes(
      "function f(xs: list[integer]? = [1]) {\n    let copied = xs\n    if copied != null {\n        copied.add(1.5)\n    }\n    return xs\n}\nlet r = f([2.5])\nexit",
    ),
    [["TSV041", "2.5"]],
  );
});

test("a widened copy never changes a function result's original", () => {
  assert.deepEqual(
    codes(
      "function f(flag: boolean) {\n    if flag {\n        return [1]\n    }\n}\nlet a = f(true)\nif a != null {\n    a.add(1.5)\n}\nlet b: list[integer]? = f(true)\nexit",
    ),
    [],
  );
});

test("only integers convert implicitly: division gives a number, and durations need a unit", () => {
  assert.deepEqual(
    // #6410: the message omits the option of declaring n as number.
    mismatches("let n: integer = 2.0\nexit")[0]?.[1],
    "'n' is declared as a whole number (integer), so it cannot take a number. Round the number with the floor, round or ceil function first.",
  );
  assert.deepEqual(codes("let total = 10\nlet avg: integer = total / 5\nexit"), [
    ["TSV041", "total / 5"],
  ]);
  assert.deepEqual(
    mismatches("let title: string = 5\nexit")[0]?.[1],
    "'title' is declared as text (string), so it cannot take a whole number (integer). To show '5' as text, write '\"${5}\"'. To keep different types in one variable, list them before '=' in its declaration, as in ': string | integer'. If a use needs just one type, keep the other values in a separate variable.",
  );
  assert.deepEqual(
    mismatches('let joined = "Score: " + 5\nexit')[0]?.[1],
    "'+' joins text only with other text, not with a whole number (integer). Put the value in the text as '${5}' instead.",
  );
  assert.deepEqual(
    codes(
      'let n = 3\nwait n s\nwait n ms\ntimer n s\nplayAudio(file: "a.mp3", startAt: n * 1 s, endAt: 5 s)\nexit',
    ),
    [],
  );
});

test("a duration rejects numeric initializers, assignments and sums", () => {
  assert.deepEqual(mismatches("let pause: duration = 5\npause = 10\nlet later = pause + 5\nexit"), [
    [
      "TSV041",
      "'pause' is declared as duration, so it cannot start as a whole number (integer). Give the number a unit, such as '5 s'.",
      "5",
    ],
    [
      "TSV041",
      "'pause' holds a duration, so it cannot be set to a whole number (integer). Give the number a unit, such as '10 s'.",
      "10",
    ],
    [
      "TSV035",
      "'+' cannot combine a duration and a whole number (integer). A number counts as a time only with a unit after it, as in '5 s' or '(5 + 10) s'.",
      "pause + 5",
    ],
  ]);
});

test("the span of an addition with a boolean names the boolean operand", () => {
  assert.deepEqual(codes("let total = true + 1\nexit"), [["TSV043", "true"]]);
});

test("wait, timer and media bounds need duration units", () => {
  assert.deepEqual(
    codes('let n = 3\nwait n\ntimer n\nplayAudio(file: "a.mp3", startAt: n, endAt: 5 s)\nexit'),
    [
      ["TSV043", "n"],
      ["TSV043", "n"],
      ["TSV036", "n"],
    ],
  );
});

test("wait rejects text in place of a duration", () => {
  assert.deepEqual(codes('wait "soon"\nexit'), [["TSV043", '"soon"']]);
});

test("round, floor, and ceil give whole numbers as V30 section 13 specifies", () => {
  assert.deepEqual(
    sayTexts(
      [
        'say "${round(2.4)} ${round(2.5)} ${round(-2.5)} ${round(0.5)} ${round(-0.5)}"',
        'say "${floor(-2.5)} ${ceil(-2.5)} ${floor(2)} ${ceil(-0.5)}"',
        "let shares: integer = floor(10 / 4)",
        'say "${shares}"',
        "exit",
      ].join("\n"),
    ),
    ["2 3 -3 1 -1", "-3 -2 2 0", "2"],
  );
  assert.deepEqual(stated('let r = round("2")\nexit'), [["error", "TSV043", '"2"']]);
  // (a host value, checked when the script runs)
  const hosted = playValid('say "${round(value)}"\nexit', {
    globals: { value: "2" },
    warnings: ["TSV078"],
  });
  assert.equal(hosted.failure?.code, "TSV043");
});

test("for and randomInteger take whole-number bounds, a switch range takes any number", () => {
  // V30 §6 rejects a bound that can hold a fraction instead of truncating it.
  assert.deepEqual(mismatches('let count = 5\nfor i in 1..=count / 2 {\n    say "${i}"\n}\nexit'), [
    [
      "TSV010",
      "A 'for' loop needs a range of whole numbers, but 'count / 2' is a number that can have decimals. Round the number with the floor, round or ceil function first.",
      "count / 2",
    ],
  ]);
  assert.deepEqual(mismatches("let n = 4\nlet r = randomInteger((0..n))\nn = n / 2\nexit"), [
    [
      "TSV010",
      "randomInteger(range) needs a range of whole numbers, but 'n' is a number that can have decimals. 'n' is a number because line 3 can store a non-whole number in it. Round the number with the floor, round or ceil function first.",
      "n",
    ],
  ]);
  assert.deepEqual(
    codes(
      'let low: number = 1\nfor i in low..2.0 {\n    say "${i}"\n}\nlet r = randomInteger(low..=6)\nexit',
    ),
    [
      ["TSV010", "low"],
      ["TSV010", "2.0"],
      ["TSV010", "low"],
    ],
  );
  assert.deepEqual(codes('let n: number = 2\nfor i in 1..=n {\n    say "${i}"\n}\nexit'), [
    ["TSV010", "n"],
  ]);
  assert.deepEqual(
    sayTexts('let count = 5\nfor i in 1..=floor(count / 2) {\n    say "${i}"\n}\nexit'),
    ["1", "2"],
  );
  assert.deepEqual(
    sayTexts(
      'let v = 3.7\nswitch v {\n    case 0..4 {\n        say "low"\n    }\n    case 4..=10 {\n        say "high"\n    }\n}\nexit',
    ),
    ["low"],
  );
});

test("a fractional argument supplies both a loop bound and a wait bound", () => {
  // V30 §11: `count(2.5)` makes `n` a number in every call, so each bound is an error (V30 §6).
  const source =
    'function count(n) {\n    for i in 1..=n {\n        say "${i}"\n    }\n    wait (1..n) s\n}\ncount(2.5)\nexit';
  assert.deepEqual(
    compileSource(source).diagnostics.map(({ severity, code, span }) => [
      severity,
      code,
      span.start.offset,
    ]),
    [
      ["error", "TSV010", source.indexOf("1..=n") + 4],
      ["error", "TSV010", source.indexOf("1..n") + 3],
    ],
  );
});

test("a wait range needs a whole-number end", () => {
  assert.deepEqual(mismatches("let n = 17 / 2\nwait (1..n) s\nexit"), [
    [
      "TSV010",
      "A wait needs a range of whole numbers, but its end is a number. Round the bounds with the floor, round or ceil function first.",
      "n",
    ],
  ]);
});

test("timer ranges need whole-number bounds", () => {
  const timers = mismatches(
    'let n = 17 / 2\ntimer (1..=n) s\nlet t = timer async (n..10) min {\n    say "late"\n}\nexit',
  );
  assert.deepEqual(
    timers.map(([code, , site]) => [code, site]),
    [
      ["TSV010", "n"],
      ["TSV010", "n"],
    ],
  );
  assert.ok(timers[0]![1].startsWith("A timer needs a range of whole numbers"));
});

test("a wait range rejects a number even when the value is whole", () => {
  // V30 §6 uses the bound's type, even when its current value is 2.
  assert.deepEqual(codes("let n: number = 2\nwait (1..=n) s\nexit"), [["TSV010", "n"]]);
});
