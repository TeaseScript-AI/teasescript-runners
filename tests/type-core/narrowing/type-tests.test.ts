import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../../src/runtime/host-data/script-storage.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { everyStopResumed, firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";
import { stated } from "../../helpers/type-core/type-enforcement-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function diagnostics(source: string): [string, string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.severity,
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

function errors(source: string): [string, string][] {
  return diagnostics(source)
    .filter(([severity]) => severity === "error")
    .map(([, code, , text]) => [code, text]);
}

function sayTexts(source: string, warnings: readonly string[] = []): string[] {
  const result = playValid(source, { warnings });
  assert.equal(result.failure, null, JSON.stringify(result.failure));
  return result.said;
}

/** Hides a value's type from the compiler, so a test decides it at runtime. */
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";

test("a type test is true exactly when the value may be stored in a place of that type", () => {
  const cases: readonly (readonly [value: string, type: string, expected: boolean])[] = [
    ['"a"', "string", true],
    ["5", "integer", true],
    ["2.0", "integer", true],
    ["2.5", "integer", false],
    ["5", "number", true],
    ["true", "boolean", true],
    ["2 s", "duration", true],
    ["null", "null", true],
    ["null", "integer?", true],
    ["5", "integer?", true],
    ['"a"', "integer | string", true],
    ["[1, 2]", "integer[]", true],
    ["[1, 2.5]", "integer[]", false],
    ["[]", "integer[]", true],
    ["mixed", "(integer | string)[]", true],
    ["mixed", "integer[] | string[]", false],
    ["[1]", "list", true],
    ['set["a"]', "string set", true],
    ["set[1]", "set", true],
    ["{ a: 1 }", "object", true],
    ["1..3", "range", true],
    ["[1]", "object", false],
    ['"2026-01-01"', "date", false],
  ];
  const source =
    DYNAMIC +
    'let mixed: (integer | string)[] = [1, "a"]\n' +
    cases
      .map(
        ([value, type], index) =>
          `let v${index} = dynamic(${value})\nsay "\${v${index} is ${type}}"`,
      )
      .join("\n") +
    "\nexit";
  assert.deepEqual(
    sayTexts(source),
    cases.map(([, , expected]) => String(expected)),
  );
  assert.deepEqual(
    sayTexts(
      `${DYNAMIC}speaker vera {}\nlet voice = dynamic(vera)\nlet clock = dynamic(timer async 5 s)\nsay "\${voice is speaker} \${clock is timer} \${clock is media} \${voice is not speaker}"\nexit`,
    ),
    ["true true false false"],
  );
});

test("a type test evaluates its operand once and never changes it", () => {
  const result = everyStopResumed(
    compileValidPlan(
      [
        DYNAMIC,
        "let count = 0",
        "function next {\n    count += 1\n    return count\n}",
        'let first = dynamic(next()) is integer\nsay "${first} ${count}"',
        "let items = [1, 2]",
        'let typed = dynamic(items) is integer[]\nsay "${typed} ${items.length}"',
        "exit",
      ].join("\n"),
    ),
  );
  assert.equal(result.status, "halted");
  assert.deepEqual(saidTexts(result.events), ["true 1", "true 2"]);
});

/**
 * Values whose paths may lead to nothing, which the branch that runs gives again, so that the checker does not know
 * what they hold; functions that say when a key calls them, empty a list, and wait.
 */
const PATHS = `global speaker anna {
    name: "Anna"
}
let who = anna
let xs = [5, 7]
let rows = [[5]]
let held = [[5]]
let spent = [9]
let none: integer[] = []
let names = ["a"]
let ages = dict{"a": 5}
let box = { size: 1 }
if randomInteger(1..=2) > 0 {
    box = { depth: 1 }
    xs = [5, 7]
    rows = [[5]]
    none = []
    names = ["a"]
    ages = dict{"a": 5}
} else {
    anna.avatar = "anna.png"
}
function at(index: integer): integer {
    say "called"
    return index
}
function emptied: integer {
    held.clear()
    return 0
}
function later: boolean {
    wait 1 s
    return true
}
`;

test("is, == and != answer where a path leads to nothing, as for null, and the rest of the path does not run", async () => {
  const cases: readonly (readonly [condition: string, said: readonly string[]])[] = [
    ["xs[1] is integer", ["yes"]],
    ["xs[2] is integer", ["no"]],
    ["xs[-1] is integer", ["no"]],
    ["xs[2] is not integer", ["yes"]],
    ['ages["b"] is integer', ["no"]],
    ['ages["b"] is null', ["yes"]],
    ['ages["b"] is not null', ["no"]],
    ['ages["b"] is integer?', ["yes"]],
    ["box.size is integer", ["no"]],
    ["none.first is integer", ["no"]],
    ["none.random is integer", ["no"]],
    ['dict{"a": 5}["b"] is integer', ["no"]],
    ["who.avatar is string", ["no"]],
    ["playerProfile.firstName is string", ["no"]],
    ["ages[names[1]] is integer", ["no"]],
    ["rows[0][at(0)] is integer", ["called", "yes"]],
    ["rows[0][at(1)] is integer", ["called", "no"]],
    ["rows[1][at(0)] is integer", ["no"]],
    // (the path before the key is held while the key, a path itself, leads to nothing)
    ["rows[0][xs[at(2)]] is integer", ["called", "no"]],
    ["held[0][emptied()] is integer", ["no"]],
    // (the steps before a key that changes a list are held in the expression itself)
    ["rows[0][xs[spent.removeFirst()]] is integer", ["no"]],
    // (what is held at a wait is saved)
    ["rows[1][at(0)] is integer or later()", ["yes"]],
    ["xs[2] is integer or xs[0] is integer", ["yes"]],
    ["xs[2] == 5", ["no"]],
    ["5 != xs[2]", ["yes"]],
    ["xs[-1] == null", ["yes"]],
    ['null != ages["b"]', ["no"]],
    ["box.size == 1", ["no"]],
    ["none.first != 5", ["yes"]],
    ['who.avatar == "anna.png"', ["no"]],
    ['playerProfile.firstName == "Anna"', ["no"]],
    ["ages[names[1]] == 5", ["no"]],
    ['xs[2] == ages["b"]', ["yes"]],
    ['xs[2] != ages["b"]', ["no"]],
    ["rows[0][at(0)] == 5", ["called", "yes"]],
    // (the other side runs, a key after a missing step does not)
    ["rows[1][at(0)] == at(1)", ["called", "no"]],
    ["at(1) == rows[1][at(0)]", ["called", "no"]],
    ["rows[0][at(1)] == rows[0][at(2)]", ["called", "called", "yes"]],
    ["rows[1][at(0)] == later()", ["no"]],
  ];
  const source = cases
    .map(([condition]) => `if ${condition} {\n    say "yes"\n} else {\n    say "no"\n}`)
    .join("\n");
  // (a wait, since a reference that a test left held is a defect at the next stop)
  const { said } = await playContinued(`${PATHS}${source}\nwait 1 s\nsay "after"\nexit`, {
    // (`ages["b"] is integer?` is always true, and the dict's literal has no "b")
    warnings: ["TSV065", "TSV065"],
  });
  assert.deepEqual(said, [...cases.flatMap(([, texts]) => texts), "after"]);
});

test("a switch counts a missing value as null: the first case that takes it runs, else the default, else none", async () => {
  const cases: readonly (readonly [subject: string, cases: string, said: readonly string[]])[] = [
    ["xs[2]", 'case 5 { say "five" } default { say "none" }', ["none"]],
    ["xs[2]", 'case 5 { say "five" }', []],
    [
      'ages["b"]',
      'case 0..=9 { say "low" } case null { say "null" } case is null { say "x" }',
      ["null"],
    ],
    ["box.size", 'case is integer { say "whole" } case is not integer { say "other" }', ["other"]],
    ["none.first", 'case is integer? { say "maybe" } default { say "none" }', ["maybe"]],
    ["rows[1][at(0)]", 'case 5 { say "five" } default { say "none" }', ["none"]],
    ["rows[0][at(0)]", 'case 5 { say "five" } default { say "none" }', ["called", "five"]],
  ];
  const source = cases.map(([subject, texts]) => `switch ${subject} { ${texts} }`).join("\n");
  const { said } = await playContinued(`${PATHS}${source}\nwait 1 s\nsay "after"\nexit`, {
    warnings: ["TSV065", "TSV065"],
  });
  assert.deepEqual(said, [...cases.flatMap(([, , texts]) => texts), "after"]);
});

test("a use of something missing still stops, also on a tested path, and its message says how to go on", () => {
  for (const source of [
    'let names = ["a"]\nlet ages = dict{"a": 5}\nif ages["${names[1]}"] is integer { say "yes" }\nexit',
    'let xs = [5, 7]\nif xs[xs[2] + 1] is integer { say "yes" }\nexit',
    'let xs = [5, 7]\nswitch xs[2] + 1 { case is integer { say "yes" } }\nexit',
  ])
    assert.equal(playValid(source).failure?.code, "TSR025", source);
  const fallback = 'let xs = [5, 7]\nif (xs[2] otherwise 5) == 5 { say "yes" }\nexit';
  assert.equal(playValid(fallback, { warnings: ["TSV062"] }).failure?.code, "TSR025");
  const missing =
    'Dictionary has no key "b". Check game.contains(key) first, or read it with game.get(key, default: null).';
  const compare = " To go on where it is missing, write '== true' after it.";
  for (const [line, advice] of [
    ["let kept = game[key]", ""],
    ['if game[key] { say "yes" }', compare],
    ['if not game[key] { say "yes" }', compare],
    ['if later() and game[key] { say "yes" }', compare],
    ['if key == "b" and game[key] { say "yes" }', compare],
    ['while game[key] { say "yes" }', compare],
    [
      'if counts[key] > 5 { say "yes" }',
      " '==' goes on where something is missing, but '>' needs a value.",
    ],
  ] as const) {
    const setup =
      'function later { return true }\nlet game = dict{"a": true}\nlet counts = dict{"a": 1}\nlet key = ["b"].random\n';
    assert.equal(
      playValid(`${setup}${line}\nexit`).failure?.message,
      `${missing.replaceAll("game", line.includes("counts") ? "counts" : "game")}${advice}`,
      line,
    );
  }
  const outside = 'if data.a is integer { say "yes" }\nexit';
  assert.equal(
    playValid(outside, { globals: { data: 5 }, warnings: ["TSV043"] }).failure?.code,
    "TSR017",
  );
});

test("the compiler knows that a test may meet nothing: the code after it runs, and a warning says what still stops", () => {
  const xs = "let xs = [5, 7]\n";
  const counting = `${xs}let i = 0\nwhile xs[i] is integer { i = i + 1 }\nsay i\nexit`;
  assert.deepEqual(sayTexts(counting), ["2"]);
  // (a list of whole numbers holds no null, and a list of true and false has a case for each)
  const compared = `${xs}let i = 0\nwhile i < 5 and xs[i] != null { i = i + 1 }\nsay i\nexit`;
  assert.deepEqual(sayTexts(compared), ["2"]);
  const tell =
    'function tell(flags, i) {\n    switch flags[i] {\n        case true { return "yes" }\n        case false { return "no" }\n    }\n    return "none"\n}\n';
  assert.deepEqual(
    sayTexts(`${tell}say tell([true], 0)\nsay tell([true], 1)\nexit`, ["TSV078", "TSV078"]),
    ["yes", "none"],
  );
  const warned = (condition: string, setup = ""): string[] =>
    compileSource(`${setup}if ${condition} { say "yes" }\nexit`, {
      globals: ["data"],
    }).diagnostics.map(({ message }) => message.split(". ")[0]!);
  assert.deepEqual(warned("data.a is integer"), [
    "'data' may be of a type that never has property 'a' here",
  ]);
  assert.deepEqual(warned("data[0] is integer"), [
    "'data' may be of a type that never has elements here",
  ]);
  assert.deepEqual(warned("data.a == 5"), [
    "'data' may be of a type that never has property 'a' here",
  ]);
  assert.ok(warned("data.a > 5").includes("'data' may not have property 'a' here"));
  // (a list of whole numbers holds no null, but `xs[i]` past its end counts as null)
  const cased = `${xs}let i = randomInteger(1..=2)\nswitch xs[i] {\n    case null { say "none" }\n    default { say "one" }\n}\nexit`;
  assert.deepEqual(diagnostics(cased), []);
  // (a step that an earlier one may not reach stops nothing)
  const box = `${xs}let box = { size: { depth: 1 } }\nif chance(50) { box = { name: 1 } }\n`;
  assert.deepEqual(warned("xs[box.size.depth] is null", box), []);
  assert.deepEqual(warned("xs[data.a] is integer", xs), [
    "'data' may be of a type that never has property 'a' here",
    "A list index must be a whole number (integer), but 'data.a' may be a value of another type here",
  ]);
});

test("a file may end in a type test only where the checker knows what every step of its path finds", () => {
  const xs = "let xs = [4, 5]\n";
  const ages = 'let ages = dict{"a": 1}\n';
  const who =
    'global speaker anna {\n    name: "Anna"\n    score: 1\n}\n' +
    'global speaker bea { name: "Bea" }\nlet who = anna\n';
  const moved = `${who}if chance(50) { who = bea }\n`;
  const same = `${xs}function same(value) { return value }\nlet i = randomInteger(1..=2)\n`;
  // (each row: what is there, and what the same path loses when one thing about it is not certain)
  for (const [setup, condition, certain] of [
    [xs, "xs[1] is integer", true],
    [xs, "xs[2] is integer?", true],
    [xs, "xs[2] is integer", false],
    [`${xs}xs = [6]\n`, "xs[0] is integer", true],
    [`${xs}xs[0] = 6\n`, "xs.last is integer", true],
    [`${xs}if chance(50) { xs.clear() }\n`, "xs[0] is integer", false],
    ["let rows = [[1, 2], [1]]\nrows.reverse()\n", "rows[0][1] is integer", false],
    // (an identity call's argument is no step of the path: it stops as anywhere)
    [same, "same(xs[i]) is integer", true],
    ["let xs = set[4]\n", "xs.random is integer", true],
    ["let xs: integer[] = []\n", "xs.first is null", true],
    ["let box = { sizes: [[4]] }\n", "box.sizes.first[0] is integer", true],
    ["let box = { sizes: [[4]] }\nbox.sizes[0].clear()\n", "box.sizes[0][0] is integer", false],
    [ages, 'ages["a"] is integer', true],
    [`${ages}let names = ["a"]\n`, "ages[names[0]] is integer", true],
    [`${ages}ages["b"] = 2\n`, 'ages["b"] is integer', true],
    [`${ages}if chance(50) { ages["b"] = 2 }\n`, 'ages["b"] is integer', false],
    ["", "playerProfile.alias is string", true],
    ["", "playerProfile.firstName is string", false],
    ["", "player.alias is string", true],
    ['player.firstName = "Jane"\n', "player.firstName is string", true],
    ["player.copyFrom(playerProfile)\n", "player.firstName is string", false],
    [who, "who.score is integer", true],
    [moved, "who.score is integer", false],
  ] as const) {
    const source = `${setup}if ${condition} { exit }`;
    const ends = errors(source).map(([code]) => code);
    assert.deepEqual(ends, certain ? [] : ["TSV052"], source);
  }
  // (a function reads what nothing resizes)
  const typed = (change: string): readonly unknown[] =>
    errors(
      `${xs}function first: integer {\n    if xs[0] is integer { return 1 }\n}\nsay first()\n${change}exit`,
    ).map(([code]) => code);
  assert.deepEqual([typed("xs[1] = 6\n"), typed("xs.clear()\n")], [[], ["TSV041"]]);
});

test("a test on a value of unknown type narrows it, for example a loaded value", () => {
  const source = [
    'let saved = load "le" + "vel", default: null',
    "let level = 1",
    "if saved is integer {",
    "    level = saved",
    "} else {",
    '    say "Your saved level was invalid, starting over."',
    "}",
    'say "${level}"',
    "exit",
  ].join("\n");
  assert.deepEqual(errors(source), []);
  const compiled = compileSource(source).plan!;
  const run_ = (value: RuntimeScriptStorageEntrySnapshot["value"]) =>
    saidTexts(firstStop(compiled, { scriptStorage: [{ key: "level", value }] }).events);
  assert.deepEqual(run_(7), ["7"]);
  assert.deepEqual(run_("high"), ["Your saved level was invalid, starting over.", "1"]);
});

test("if, else, and, or, while, and early exits narrow a plain variable", () => {
  const union = 'let reward: integer | string = 10\nif chance(50) {\n    reward = "long"\n}\n';
  for (const body of [
    'if reward is integer {\n    say "${reward + 1}"\n} else {\n    let s: string = reward\n}',
    "if reward is not integer {\n    let s: string = reward\n} else {\n    let n: integer = reward\n}",
    "let big = reward is integer and reward > 3",
    "let small = reward is string or reward < 3",
    "while reward is integer {\n    reward = reward + 1\n    if reward > 3 {\n        break\n    }\n}",
    "if reward is string {\n    exit\n}\nlet n: integer = reward",
    "function f(x: integer | string): integer {\n    if x is string {\n        return 0\n    }\n    return x + 1\n}",
    'let maybe: string? = null\nif chance(50) {\n    maybe = "x"\n}\nif maybe != null and maybe == "x" {\n    say maybe\n}',
  ])
    assert.deepEqual(errors(`${union}${body}\nexit`), [], body);
});

test("a sum of a union narrowed to one kind compiles, and without a test is a compile error at the read (V30 §13)", () => {
  const union = 'let x: integer | string = 10\nif chance(50) {\n    x = "long"\n}\n';
  compileValidPlan(`${union}if x is integer {\n    say "\${x + 1}"\n}\nexit`);
  assert.deepEqual(errors(`${union}let y = x + 1\nexit`), [["TSV043", "x"]]);
  // A list's join holds its elements' union on: its later use is V30's error, never a plan (#3965).
  assert.notDeepEqual(
    errors('let xs: (integer | string)[] = [10, "a"]\nlet ys = xs + [1]\nsay ys[1] + 1\nexit'),
    [],
  );
});

test("tests overlap: an else branch keeps what the test cannot exclude", () => {
  assert.deepEqual(
    errors(
      "let r: number = 2.5\nif r is integer {\n    let i: integer = r\n} else {\n    let n: number = r\n}\nexit",
    ),
    [],
  );
  assert.deepEqual(
    errors(
      "let r: number = 2.5\nif chance(50) {\n    r = 2\n}\nif r is not integer {\n    let i: integer = r\n}\nexit",
    ),
    [["TSV041", "r"]],
  );
});

test("a call, wait, or shared assignment cancels narrowing", () => {
  const union = 'let v: integer | string = 1\nif chance(50) {\n    v = "y"\n}\n';
  const change = 'function change {\n    v = "x"\n}\n';
  // A function that may assign `v` runs, so the test no longer holds.
  assert.deepEqual(
    errors(`${union}${change}if v is integer {\n    change()\n    let i: integer = v\n}\nexit`),
    [["TSV041", "v"]],
  );
  assert.deepEqual(
    errors(`${union}${change}if v is integer {\n    wait 1 s\n    let i: integer = v\n}\nexit`),
    [["TSV041", "v"]],
  );
  // Nothing else assigns `v`, so a wait keeps it narrowed.
  assert.deepEqual(
    errors(`${union}if v is integer {\n    wait 1 s\n    let i: integer = v\n}\nexit`),
    [],
  );
  // At most one block of a `switch` runs: each starts from the facts before it, and they meet after it.
  const cases = (blocks: string) =>
    `${union}let n = 2\nif v is integer {\n    switch n {\n${blocks}    }\n`;
  assert.deepEqual(
    errors(
      `${cases('        case 1 {\n            v = "s"\n        }\n        case 2 {\n            let i: integer = v\n        }\n')}}\nexit`,
    ),
    [],
  );
  assert.deepEqual(
    errors(
      `${cases('        case 1 {\n            v = "s"\n        }\n')}    let i: integer = v\n}\nexit`,
    ),
    [["TSV041", "v"]],
  );
  assert.deepEqual(
    errors(
      `${cases("        case 1 {\n            v = 2\n        }\n        default {\n            v = 3\n        }\n")}    let i: integer = v\n}\nexit`,
    ),
    [],
  );
  // An assignment in a `switch` inside a loop cancels narrowing at the loop's start.
  assert.deepEqual(
    errors(
      `${union}let n = 2\nif v is integer {\n    repeat 2 {\n        let i: integer = v\n        switch n {\n            case 1 {\n                v = "z"\n            }\n        }\n    }\n}\nexit`,
    ),
    [["TSV041", "v"]],
  );
  // A button used as a value waits for the player too, also inside a loop condition.
  const timer = 'timer async 1 s {\n    v = "x"\n}\n';
  assert.deepEqual(
    errors(
      `${union}${timer}if v is integer {\n    let pressed = showButton "Go"\n    let i: integer = v\n}\nexit`,
    ),
    [["TSV041", "v"]],
  );
  assert.deepEqual(
    errors(
      `${union}${timer}if v is integer {\n    while (showButton "Go") < 1 s {\n        let i: integer = v\n    }\n}\nexit`,
    ),
    [["TSV041", "v"]],
  );
  // An assignment in a loop cancels narrowing at the loop's start.
  assert.deepEqual(
    errors(
      `${union}if v is integer {\n    repeat 2 {\n        let i: integer = v\n        v = "z"\n    }\n}\nexit`,
    ),
    [["TSV041", "v"]],
  );
  // A function body does not inherit narrowed facts.
  assert.deepEqual(
    errors(
      `${union}if v is integer {\n    say "x"\n}\nfunction f {\n    let i: integer = v\n}\nexit`,
    ),
    [["TSV041", "v"]],
  );
  // Changing an element through a call or in an earlier iteration changes the collection, so its element type is
  // checked again at runtime; a test in each iteration keeps it known.
  const list = "let xs: list = [1]\n";
  for (const body of [
    'function change {\n    xs[0] = "x"\n}\nif xs is integer[] {\n    change()\n    let n: integer = xs[0]\n}',
    'if xs is integer[] {\n    repeat 2 {\n        let n: integer = xs[0]\n        xs[0] = "x"\n    }\n}',
    'function change {\n    (xs.add)("x")\n}\nif xs is integer[] {\n    change()\n    let n: integer = xs[1]\n}',
  ])
    assert.equal(playValid(`${list}${body}\nexit`).failure?.code, "TSR058", body);
  assert.equal(
    playValid(
      `${list}repeat 2 {\n    if xs is integer[] {\n        let n: integer = xs[0]\n    }\n    xs[0] = "x"\n}\nexit`,
    ).failure,
    null,
  );
});

test("a loop keeps a narrowing that only code a literal rules out would end", () => {
  // Where `reset` runs, `x` may be null afterwards, also on the loop's next iteration (rule 5.5).
  const script = (condition: string, body: readonly string[]) =>
    [
      "let x: integer | null = 1",
      "let m: integer | null = null",
      "let calls = 0",
      "function reset {",
      "    x = null",
      "    calls += 1",
      "    return 0",
      "}",
      "let i = 0",
      `while ${condition} {`,
      "    let y = x + 1",
      "    i += 1",
      ...body.map((line) => `    ${line}`),
      "}",
      'say "${x + 1} ${calls}"',
      "exit",
    ].join("\n");
  // A literal rules out the call or the assignment in these forms, in a loop body or condition: the script compiles,
  // and at runtime `reset` never runs. A branch or loop body that never runs is reported (TSV065), an operand is not.
  for (const [condition, body, warnings] of [
    ["i < 2", ["let a = false and reset() == 0"], []],
    ["i < 2", ["let a = not true and reset() == 0"], []],
    ["i < 2", ["let a = true or reset() == 0"], []],
    ["i < 2", ["let a = (false and i > 5) and reset() == 0"], []],
    ["i < 2", ["let a = 1 otherwise reset()"], ["TSV062"]],
    ["i < 2", ["let a = m otherwise 0 otherwise reset()"], ["TSV062"]],
    ["i < 2", ["let a = (not true) otherwise reset()"], ["TSV062"]],
    ["i < 2", ["if false {", "    reset()", "}"], ["TSV065"]],
    ["i < 2", ["if false {", "    x = null", "}"], ["TSV065"]],
    ["i < 2", ["if true {", "    let a = 1", "} else {", "    reset()", "}"], ["TSV065"]],
    ["i < 2", ["if false and reset() == 0 {", '    say "never"', "}"], ["TSV065"]],
    ["i < 2", ["if i > 5 and false {", "    reset()", "}"], ["TSV065"]],
    ["i < 2", ["if (false and i > 5) and i > 0 {", "    reset()", "}"], ["TSV065"]],
    ["i < 2", ["if i > 5 or true {", "    let a = 1", "} else {", "    reset()", "}"], ["TSV065"]],
    [
      "i < 2",
      ["if i > 5 {", "    let a = 1", "} else if i > 6 and false {", "    reset()", "}"],
      ["TSV065"],
    ],
    ["i < 2", ["while i > 5 and false {", "    reset()", "}"], ["TSV065"]],
    ["i < 2", ["while false {", "    reset()", "}"], ["TSV065"]],
    ["i < 2", ["repeat 0 {", "    reset()", "}"], ["TSV065"]],
    ["i < 2", ["for e in [] {", "    reset()", "}"], ["TSV065"]],
    ["i < 2 and (true or reset() == 0)", [], []],
    ["i < (2 otherwise reset())", [], ["TSV062"]],
  ] as const) {
    const source = script(condition, body);
    const plan = compileValidPlan(source, {}, warnings);
    const result = firstStop(plan);
    assert.equal(result.session.view().failure, null, source);
    assert.deepEqual(
      result.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
      ["2 0"],
      source,
    );
  }
  // An `and` chain that a literal decides as an `if` condition, as found in the corpus check of #876.
  assert.deepEqual(
    sayTexts(
      [
        "let y: integer? = null",
        "function reset {",
        "  y = null",
        "  return true",
        "}",
        "y = 3",
        "let i = 0",
        "while i < y {",
        "  if false and reset() {",
        '    say "never"',
        "  }",
        "  i += 1",
        "}",
        'say "${i}"',
        "exit",
      ].join("\n"),
      ["TSV065"],
    ),
    ["3"],
  );
  // Where a call may run, it still ends the narrowing at the loop's start, and so after the loop.
  for (const [condition, body] of [
    ["i < 2", ["let a = i > 5 and reset() == 0"]],
    ["i < 2", ["let a = false or reset() == 0"]],
    ["i < 2", ["let a = m otherwise reset()"]],
    ["i < 2", ["if false {", "    let a = 1", "} else {", "    reset()", "}"]],
    ["i < 2", ["if i > 5 or false {", "    reset()", "}"]],
    ["i < 2", ["if true and i > 5 {", "    reset()", "}"]],
    ["i < 2", ["while i > 5 {", "    reset()", "}"]],
    ["i < 2", ["repeat 1 {", "    reset()", "}"]],
    ["i < 2", ["for e in [1] {", "    reset()", "}"]],
    ["i < 2 or reset() == 0", []],
  ] as const)
    assert.deepEqual(
      errors(script(condition, body)),
      [
        ["TSV043", "x"],
        ["TSV043", "x"],
      ],
      script(condition, body),
    );
});

test("a change in place keeps a null check, but not a test the change may undo", () => {
  // The check cannot be decided at compile time, so only what the change keeps is tested.
  const pick =
    "function pick(n: integer): integer[]? {\n    if n > 0 {\n        return [1]\n    }\n    return null\n}\n";
  const values = `${pick}let values: integer[]? = pick(1)\n`;
  // A timer adds to the list, which stays a list: after the wait, the check still holds.
  const added = `${values}timer async 1 s {\n    if values != null {\n        values.add(3)\n    }\n}\nif values != null {\n    wait 2 s\n    values.add(4)\n    say "${"${values.length}"}"\n}\nexit`;
  assert.deepEqual(errors(added), []);
  const plan = compileValidPlan(added);
  const { session } = firstStop(plan);
  session.observeTime(2_000);
  assert.deepEqual(saidTexts(session.run().events), ["3"]);
  // So does a list that a loop adds to, also one that clears it.
  for (const change of ["names.add(name)", "names.clear()"])
    assert.deepEqual(
      sayTexts(
        `let names: string[] | null = []\nfor name in ["a", "b"] {\n    ${change}\n}\nsay "${"${names.length}"}"\nexit`,
      ),
      [change.endsWith("clear()") ? "0" : "2"],
      change,
    );
  // A store into an element or property changes the list or object in place too: in a loop, in a function, and in a
  // timer.
  assert.deepEqual(
    sayTexts(
      'let values: integer[] | null = [1, 2, 3]\nfor i in 0..2 {\n    values[i] = 0\n}\nsay "${values[0]}"\nexit',
    ),
    ["0"],
  );
  assert.deepEqual(
    sayTexts(
      'let box = null\nbox = { count: 0 }\nlet i = 0\nwhile i < 3 {\n    box.count = i\n    i += 1\n}\nsay "${box.count}"\nexit',
    ),
    ["2"],
  );
  assert.deepEqual(
    sayTexts(
      `${values}function reset {\n    if values != null {\n        values[0] = 7\n    }\n}\nif values != null {\n    reset()\n    say "${"${values[0]}"}"\n}\nexit`,
    ),
    ["7"],
  );
  const stored = `${pick}function show {\n    let values: integer[]? = pick(1)\n    timer async 1 s {\n        if values != null {\n            values[0] = 5\n        }\n    }\n    if values != null {\n        wait 2 s\n        say "${"${values[0]}"}"\n    }\n}\nshow()\nexit`;
  const storedPlan = compileValidPlan(stored);
  const later = firstStop(storedPlan).session;
  later.observeTime(2_000);
  assert.deepEqual(saidTexts(later.run().events), ["5"]);
  // An assignment may make it null.
  assert.deepEqual(
    errors(
      `${values}timer async 1 s {\n    values = null\n}\nif values != null {\n    wait 2 s\n    say "${"${values.length}"}"\n}\nexit`,
    ),
    [["TSV043", "values"]],
  );
  // An empty list is both a list of integers and a list of text, so a timer may add text to it.
  assert.deepEqual(
    errors(
      'let items: integer[] | string[] = []\ntimer async 1 s {\n    if items is string[] {\n        items.add("x")\n    }\n}\nif items is integer[] {\n    wait 2 s\n    let n: integer = items[0]\n}\nexit',
    ),
    [["TSV041", "items[0]"]],
  );
});

test("media pacing and loading, and handle writes, cancel narrowing where a handler may run: a warning and a check (V30 §13)", () => {
  const shared = 'let reward: integer | string = 1\ntimer async 1 s {\n    reward = "changed"\n}\n';
  const music = 'let music = playAudio async "a.mp3"\n';
  for (const body of [
    'if reward is integer {\n    let clip = playAudio async "a.mp3"\n    let result: integer = reward\n}',
    `${music}if reward is integer {\n    music.pause()\n    let result: integer = reward\n}`,
    // A media volume write waits for pacing before its value is evaluated.
    `${music}if reward is integer {\n    music.volume = reward\n}`,
    "function finish(handle: timer | media) {\n    if reward is integer {\n        handle.remaining = 0 s\n        let result: integer = reward\n    }\n}",
  ])
    assert.deepEqual(stated(`${shared}${body}\nexit`), [["warning", "TSV041", "reward"]], body);
});

test("takePhoto() gives text or null and cancels narrowing while the Playroom captures: a warning and a check (V30 §13)", () => {
  const shared = 'let reward: integer | string = 1\ntimer async 1 s {\n    reward = "changed"\n}\n';
  assert.deepEqual(
    stated(
      `${shared}if reward is integer {\n    let photo = takePhoto()\n    let result: integer = reward\n}\nexit`,
    ),
    [["warning", "TSV041", "reward"]],
  );
  assert.deepEqual(errors("let photo: string? = takePhoto()\nexit"), []);
  assert.deepEqual(errors("let photo: number = takePhoto()\nexit"), [["TSV041", "takePhoto()"]]);
});

test("a break keeps what is known where it happens, and exhaustive tests end a function", () => {
  assert.deepEqual(
    errors(
      "function pick(value: integer | string): integer {\n    while true {\n        break\n        value = 1\n    }\n    return value\n}\nexit",
    ),
    [["TSV041", "value"]],
  );
  assert.deepEqual(
    errors(
      'function f(x: integer | string): integer {\n    if x is integer {\n        return x\n    }\n    if x is string {\n        return 0\n    }\n}\nlet answer = f("x")\nexit',
    ),
    [],
  );
});

test("tests on undecided places and on collections keep every value that may pass", () => {
  // A place decided only by a value of unknown type takes the tested type.
  assert.deepEqual(
    errors(
      `${DYNAMIC}let x = null\nx = dynamic(1)\nif x is integer {\n    let text: string = x\n}\nexit`,
    ),
    [["TSV041", "x"]],
  );
  // An empty list passes a test of any element type, and element unions overlap member by member.
  assert.deepEqual(sayTexts('let xs: integer[] = []\nsay "${xs is string[]}"\nexit'), ["true"]);
  assert.deepEqual(
    sayTexts(
      'function f(xs: (integer | string)[]) {\n    say "${xs is (integer | boolean)[]}"\n}\nf([1])\nexit',
    ),
    ["true"],
  );
  // Every number passes `integer | number`, so an element stays a `number`, as under `is number dict` (#7105).
  assert.deepEqual(
    errors(
      'function f(d: number dict) {\n    if d is (integer | number) dict {\n        let k: integer = d["a"]\n    }\n}\nf(dict{"a": 4.0})\nexit',
    ),
    [["TSV041", 'd["a"]']],
  );
  // A test is not a first value: an empty list or set still takes its element type from the first one stored.
  for (const source of [
    'let xs = []\nif xs is string[] {\n    say "empty"\n}\nxs.add(1)\nexit',
    "let xs = []\nif xs is string[] {\n    xs.add(1)\n}\nexit",
    "let xs = set[]\nif xs is string set {\n    xs.add(1)\n}\nexit",
  ])
    assert.deepEqual(errors(source), [], source);
  // A first store that fits the test still decides the element type, so a later store of another type fails.
  for (const test of ["integer[]", "(integer | string)[]"])
    assert.deepEqual(
      errors(`let xs = []\nif xs is ${test} {\n    xs.add(1)\n}\nxs.add("x")\nexit`),
      [["TSV041", '"x"']],
      test,
    );
});

test("a write that may break a narrowed collection, and an impossible test outcome, are followed exactly", () => {
  // An element of unknown type may not keep `xs is integer[]`, so the next read is checked again at runtime.
  assert.equal(
    playValid(
      `${DYNAMIC}let xs: list = [1]\nif xs is integer[] {\n    xs.add(dynamic("x"))\n    let n: integer = xs[1]\n}\nexit`,
    ).failure?.code,
    "TSR058",
  );
  // A store the narrowed type does not cover is checked against the declared type and ends the element fact, while a
  // test that excluded null still holds.
  assert.deepEqual(
    errors(
      "let p: number[] = [1.5]\nif p is integer[] {\n    p.add(1.5)\n    let k: integer = p.last\n}\nexit",
    ),
    [["TSV041", "p.last"]],
  );
  assert.deepEqual(
    errors(
      "function f(items: integer[]?) {\n    if items != null {\n        items.add(2)\n        items[0] += 1\n        say items.first\n    }\n}\nexit",
    ),
    [],
  );
  // A call while a store is evaluated ends the test's facts but not the variable's type, which takes the store.
  assert.deepEqual(
    errors(
      "let p: number[] = [1]\nfunction amount {\n    p.add(2)\n    return 1.5\n}\nif p is integer[] {\n    p.add(amount())\n}\nexit",
    ),
    [],
  );
  for (const body of [
    "while true {\n        if x is string {\n            break\n        }\n        return 1\n    }",
    "if x is string or true {\n        return 1\n    }",
  ])
    assert.deepEqual(
      errors(`function f(x: integer): integer {\n    ${body}\n}\nsay "\${f(1)}"\nexit`),
      [],
      body,
    );
});

test("code that a test rules out is checked with the tested variable holding no value", () => {
  // After `let x: integer? = null`, `x` is null, so the branch of `x != null` never runs; it is still checked
  // (rule 1.8), but `x` holds nothing there, so a store of `x` is no mismatch. Also for the forms that negate a test,
  // combine it, or repeat it.
  for (const condition of [
    "if x != null {",
    "if x is not null {",
    "if not (x == null) {",
    "if x != null and o == 0 {",
    "while x != null {",
  ])
    assert.deepEqual(
      errors(
        `let x: integer? = null\nlet o = 0\n${condition}\n    o = x\n    x = null\n}\nsay "\${o}"\nexit`,
      ),
      [],
      condition,
    );
  for (const condition of ["x == null", "x == null or o == 0"])
    assert.deepEqual(
      errors(
        `let x: integer? = null\nlet o = 0\nif ${condition} {\n    o = 1\n} else {\n    o = x\n}\nexit`,
      ),
      [],
      condition,
    );
  // So is the right operand of `and` or `or` that the left operand rules out (#831).
  for (const value of ["v != null and v.length > 0", "v == null or v.length > 0"])
    assert.deepEqual(
      sayTexts(`let v: string[]? = ["a"]\nv = null\nlet t = ${value}\nsay "\${t}"\nexit`),
      [value.startsWith("v !=") ? "false" : "true"],
      value,
    );
  // Other mismatches in such code, and mismatches where the outcome is reached, are still reported.
  assert.deepEqual(
    errors('let x: integer? = null\nlet o = 0\nif x != null {\n    o = "text"\n}\nexit'),
    [["TSV041", '"text"']],
  );
  assert.deepEqual(errors('let x: integer? = 5\nlet o = "s"\nif x != null {\n    o = x\n}\nexit'), [
    ["TSV041", "x"],
  ]);
});

test("a type test inside parentheses or brackets continues before '|', and 'is' explains a set value", () => {
  for (const [before, after] of [
    ["let passed = (", ')\nsay "${passed}"'],
    ['function show(value) {\n    say "${value}"\n}\nshow(', ")"],
    ["let passed = [", ']\nsay "${passed[0]}"'],
  ])
    assert.deepEqual(
      sayTexts(`${DYNAMIC}${before}dynamic(1) is integer\n    | string${after}\nexit`),
      ["true"],
    );
  // Parameter defaults and named arguments are inside parentheses too; a block or text inside them is not.
  for (const source of [
    'function show(passed = 1 is integer\n    | string) {\n    say "${passed}"\n}\nshow()\nexit',
    'let m = playAudio(file: "a.mp3", async: true, repeat: 1 is integer\n    | string)\nexit',
    'let m = (playAudio async "a.mp3" {\n    let passed = 1 is integer\n    [1].contains(1)\n})\nexit',
  ])
    assert.deepEqual(errors(source), [], source);
  assert.notDeepEqual(errors('let t = (timer async 0 s """${1 is integer\n    | string}""")'), []);
  assert.deepEqual(diagnostics("let x = set[1]\nlet passed = x is set[1]"), [
    ["error", "TSP021", "'is' checks a type. Use '==' to compare values.", "set[1]"],
  ]);
});

test("an assignment narrows the variable to the assigned value's type", () => {
  assert.deepEqual(errors("let reward: integer | string = 10\nlet points = reward + 1\nexit"), []);
  assert.deepEqual(
    errors(
      'let reward: integer | string = 10\nreward = "x"\nlet points = reward + 1\nexit',
    )[0]?.[0],
    "TSV043",
  );
  // A variable of unknown type takes a copy of the assigned value's type: each object then gets its own properties.
  assert.deepEqual(
    sayTexts(
      'let given = {}\nlet loaded = load "" + "k", default: null\nloaded = given\nloaded.flag = 1\ngiven.flag = true\nsay loaded\nsay given\nexit',
    ),
    ["{ flag: 1 }", "{ flag: true }"],
  );
  assert.deepEqual(
    errors(
      'let given = { flag: true }\nlet loaded = load "" + "k", default: null\nloaded = given\nloaded.flag = 1\nexit',
    ),
    [["TSV041", "1"]],
  );
  // What a test guarantees does not depend on a variable that widens later: a whole number stays whole there.
  for (const guard of [
    "if v is integer {\n    x = v\n}",
    "if p is integer[] {\n    x = p.first\n}",
  ])
    assert.deepEqual(
      errors(`let v = 0\nlet p = [v]\nlet x = 0\n${guard}\nv = 0.5\nlet k: integer = x\nexit`),
      [],
      guard,
    );
  assert.deepEqual(
    errors(
      "let v = 0\nlet x = 0\nif v is number {\n    x = v\n}\nv = 0.5\nlet k: integer = x\nexit",
    ),
    [["TSV041", "x"]],
  );
  // An element that may be null keeps its whole numbers apart from null.
  const nullable = (guard: string) =>
    errors(
      `let v = 0\nlet p = [v, null]\nlet x = null\n${guard}\nv = 0.5\nif x != null {\n    let k: integer = x\n}\nexit`,
    );
  for (const test of ["integer?[]", "(integer | null)[]"])
    assert.deepEqual(nullable(`if p is ${test} {\n    x = p.first\n}`), [], test);
  assert.deepEqual(nullable("if p is number?[] {\n    x = p.first\n}"), [["TSV041", "x"]]);
  // Relaxing the narrowing of an object keeps the object, so a later read is still checked.
  assert.deepEqual(
    errors(
      'let names = ["a", "b"]\nlet p = { xs: [1.5] }\nif p is object {\n    p.xs.add(1.5)\n}\nsay names[p.xs.last]\nexit',
    ),
    [["TSV043", "p.xs.last"]],
  );
});

test("a type test continues after 'is', and a type inside parentheses continues before '|' or '[]'", () => {
  const source = `function show(value: integer
    | string[]) {
    let whole = value is
        not string[]
    say "\${whole}"
}
let tags: (integer
    | string
    []) = ["a"]
show(tags)
show(2)
exit`;
  assert.deepEqual(sayTexts(source), ["false", "true"]);
});

test("is checks a type, and a provably constant test is a warning", () => {
  // Also for a value in an interpolation or in parentheses; '||' after a test is the symbolic 'or'.
  const valueTest = "'is' checks a type. Use '==' to compare values.";
  assert.deepEqual(
    diagnostics(
      'let mood = "happy"\nif mood is "happy" {\n    say "x"\n}\nsay "${mood is "happy"}"\nlet same = mood is ("happy")\nlet both = mood is string || false',
    ),
    [
      ["error", "TSP021", valueTest, '"happy"'],
      ["error", "TSP021", valueTest, '"happy"'],
      ["error", "TSP021", valueTest, '("happy")'],
      [
        "error",
        "TSP037",
        "TeaseScript writes 'or' with a space on each side instead of '||': if a or b { say \"one or both\" }",
        "||",
      ],
    ],
  );
  assert.deepEqual(
    errors("let x: integer | string = 1\nlet y = x is integer is boolean")[0]?.[0],
    "TSP020",
  );
  assert.deepEqual(diagnostics("let n = 5\nlet a = n is number\nlet b = n is string\nexit"), [
    [
      "warning",
      "TSV046",
      "'n' always holds a whole number (integer), so this test is always true.",
      "n is number",
    ],
    [
      "warning",
      "TSV046",
      "'n' holds a whole number (integer), never string, so this test is always false.",
      "n is string",
    ],
  ]);
  // A number may still be whole, and a value of unknown type may be anything.
  assert.deepEqual(
    diagnostics(
      'let r = 2.5\nlet a = r is integer\nlet s = load "" + "s", default: null\nlet b = s is integer\nexit',
    ),
    [],
  );
  assert.notEqual(compileSource("let n = 5\nlet a = n is number\nexit").plan, null);
});

test("a comparison with a value the other side can never hold is a warning, like a constant test", () => {
  assert.deepEqual(
    diagnostics(
      'let s = "a"\nlet a = s != null\nlet n: integer = 5\nlet b = n == null\nlet c = s == n\nexit',
    ),
    [
      [
        "warning",
        "TSV046",
        "'s' holds text (string), never null, so this comparison is always true.",
        "s != null",
      ],
      [
        "warning",
        "TSV046",
        "'n' holds a whole number (integer), never null, so this comparison is always false.",
        "n == null",
      ],
      [
        "warning",
        "TSV046",
        "'s' holds text (string), never a whole number (integer), so this comparison is always false.",
        "s == n",
      ],
    ],
  );
  // A list is a list before its element type is decided.
  assert.deepEqual(diagnostics("let items = []\nlet empty = items == null\nexit"), [
    [
      "warning",
      "TSV046",
      "'items' holds a list, never null, so this comparison is always false.",
      "items == null",
    ],
  ]);
  // Values that may be equal stay silent: whole and other numbers, two possibly null values, two lists that may both
  // be empty, and a value the compiler cannot know.
  assert.deepEqual(
    diagnostics(
      [
        "function f(i: integer, r: number, p: integer?, q: string?, l: integer[], m: string[]) {",
        "  let a = i == r",
        "  let b = p == q",
        "  let c = l == m",
        "  let d = p != null",
        "}",
        'let u = load "" + "u", default: null',
        "let e = u == 5",
        "exit",
      ].join("\n"),
    ),
    [],
  );
});

/** The first plan object of `kind`, with its validator path such as `$.instructions[2].value`. */
function findKind(
  value: unknown,
  kind: string,
  path = "$",
): { readonly path: string; readonly node: object } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  if ("kind" in value && value.kind === kind) return { path, node: value };
  for (const [key, item] of Object.entries(value)) {
    const found = findKind(item, kind, Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`);
    if (found !== undefined) return found;
  }
  return undefined;
}

test("plan validation rejects a malformed type test and tested path at their places", () => {
  const compiled = compileValidPlan(
    'let saved = load "le" + "vel", default: null\nlet whole = saved is integer\nexit',
  );
  for (const [description, field, value, path] of [
    ["negated that is not true or false", "negated", "yes", "negated"],
    ["unknown type kind", "type", { kind: "whole" }, "type.kind"],
    ["unknown field", "operator", "is", "operator"],
  ] as const) {
    const plan: unknown = structuredClone(compiled);
    const typeTest = findKind(plan, "typeTest");
    assert.ok(typeTest !== undefined);
    Reflect.set(typeTest.node, field, value);
    assert.deepEqual(
      validateInstructionPlan(plan).errors.map((error) => [error.code, error.path]),
      [["TSC002", `${typeTest.path}.${path}`]],
      description,
    );
  }
  const plan: unknown = structuredClone(
    compileValidPlan(
      "function at { return 0 }\nlet rows = [[5]]\nlet i = 1\nlet same = rows[i][at()] == 5\nexit",
    ),
  );
  const [path, steps] = [findKind(plan, "testedPath"), findKind(plan, "prepareReference")];
  assert.ok(path !== undefined && steps !== undefined);
  Reflect.set(path.node, "value", { kind: "steps" });
  Reflect.set(steps.node, "reached", 1_000);
  assert.deepEqual(
    validateInstructionPlan(plan)
      .errors.map((error) => error.path)
      .toSorted(),
    [`${path.path}.value.kind`, `${path.path}.value.span`, `${steps.path}.reached`].toSorted(),
  );
});
