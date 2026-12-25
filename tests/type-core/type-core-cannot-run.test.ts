import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, type CompileOptions } from "../../src/compiler.js";
import { PARKED_SENTENCE } from "../../src/type-inference/core/check-result/parked-faults.js";
import { skipping } from "../helpers/core-refusals.js";
import { planCheckList } from "../helpers/plan-checks.js";

const test = skipping(baseTest, import.meta.url);

// ADR 0021 rule 1.11: a fault at a site that cannot run is a warning; at a site that may run it stays an error. Each
// form of the rule's list, and forms beside it that may run, crossed with a fault of each consumer kind, a built-in's
// argument and a known value's fault at a word, which is no expression.

const FAULTS: Readonly<Record<string, { readonly code: string; readonly statement: string }>> = {
  store: { code: "TSV041", statement: "let title: string = 5" },
  "member store": { code: "TSV043", statement: "let box = 1\nbox.a = 3" },
  operand: { code: "TSV043", statement: "say true - 1, instant" },
  count: { code: "TSV011", statement: 'repeat 0.5 { say "x", instant }' },
  argument: { code: "TSV043", statement: 'say abs("a"), instant' },
};

const indent = (text: string): string =>
  text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");

type Files = Readonly<Record<string, string>>;
const main = (source: string): Files => ({ "main.tease": source });

/**
 * The forms of rule 1.11's list, each with the fault `f` where it cannot run; `at`, the line TSV065 alone reports in
 * the fault's file, `f` for its own first line, `null` where a function, block or file never starting says it.
 */
const CANNOT_RUN: Readonly<
  Record<string, { readonly files: (f: string) => Files; readonly at: string | null }>
> = {
  "after exit": { files: (f) => main(`say "a", instant\nexit\n${f}`), at: "f" },
  "after return": {
    files: (f) => main(`function g {\n  return\n${indent(f)}\n}\ng()\nexit`),
    at: "f",
  },
  "after break": { files: (f) => main(`repeat 2 {\n  break\n${indent(f)}\n}\nexit`), at: "f" },
  "after continue": {
    files: (f) => main(`repeat 2 {\n  continue\n${indent(f)}\n}\nexit`),
    at: "f",
  },
  "after goto": { files: (f) => main(`goto later\n${f}\nlabel later\nexit`), at: "f" },
  "after a called file's end": {
    files: (f) => ({ "main.tease": 'call "scene.tease"\nexit', "scene.tease": `end\n${f}` }),
    at: "f",
  },
  "an uncalled function": { files: (f) => main(`function g {\n${indent(f)}\n}\nexit`), at: null },
  "a function called only after exit": {
    files: (f) => main(`function g {\n${indent(f)}\n}\nexit\ng()`),
    at: "g()",
  },
  "a block nothing registers": {
    files: (f) =>
      main(`function g {\n  timer async hidden 1 s {\n${indent(indent(f))}\n  }\n}\nexit`),
    at: null,
  },
  "a file nothing starts": {
    files: (f) => ({ "main.tease": "exit", "side.tease": `${f}\nend` }),
    at: "f",
  },
  "a file only code that cannot run starts": {
    files: (f) => ({
      "main.tease": 'if 1 == 2 {\n  call "side.tease"\n}\nexit',
      "side.tease": `${f}\nend`,
    }),
    at: "f",
  },
  "if false": { files: (f) => main(`if false {\n${indent(f)}\n}\nexit`), at: "f" },
  "if 1 == 2": { files: (f) => main(`if 1 == 2 {\n${indent(f)}\n}\nexit`), at: "f" },
  "an ordering of literals": {
    files: (f) => main(`if 1 < 2 {\n  say "a", instant\n} else {\n${indent(f)}\n}\nexit`),
    at: "f",
  },
  "the else of if true": {
    files: (f) => main(`if true {\n  say "a", instant\n} else {\n${indent(f)}\n}\nexit`),
    at: "f",
  },
  "an else-if after if 1 == 1": {
    files: (f) =>
      main(
        `if 1 == 1 {\n  say "a", instant\n} else if askBoolean("b?") {\n${indent(f)}\n} else {\n  say "c", instant\n}\nexit`,
      ),
    at: "} else if",
  },
  "repeat 0": { files: (f) => main(`repeat 0 {\n${indent(f)}\n}\nexit`), at: "f" },
  "while false": { files: (f) => main(`while false {\n${indent(f)}\n}\nexit`), at: "f" },
  "for x in []": { files: (f) => main(`for x in [] {\n${indent(f)}\n}\nexit`), at: "f" },
  "after a loop over a written list of objects": {
    files: (f) => main(`for v in [{ a: 1 }] {\n  exit\n}\n${f}\nexit`),
    at: "f",
  },
  "the right side of false and": {
    files: (f) =>
      main(`function g: boolean {\n${indent(f)}\n  return true\n}\nlet ok = false and g()\nexit`),
    at: null,
  },
  "the right side of (1 == 2) and": {
    files: (f) =>
      main(
        `function g: boolean {\n${indent(f)}\n  return true\n}\nlet ok = (1 == 2) and g()\nexit`,
      ),
    at: null,
  },
  "a let switch": { files: (f) => main(`let on = false\nif on {\n${indent(f)}\n}\nexit`), at: "f" },
  "a let switch read in a function": {
    files: (f) =>
      main(`let on = false\nfunction g {\n  if on {\n${indent(indent(f))}\n  }\n}\ng()\nexit`),
    at: "f",
  },
  "the else of a true switch": {
    files: (f) =>
      main(`let on = true\nif (on) {\n  say "a", instant\n} else {\n${indent(f)}\n}\nexit`),
    at: "f",
  },
  "a global switch in a while": {
    files: (f) => main(`global on = false\nwhile on {\n${indent(f)}\n}\nexit`),
    at: "f",
  },
  "a switch statement's case its switch rules out": {
    files: (f) =>
      main(
        `let on = false\nswitch on {\n  case true {\n${indent(indent(f))}\n  }\n  case false {\n    say "a", instant\n  }\n}\nexit`,
      ),
    at: "f",
  },
  // (owner decision 140125 on #7663: a condition of literals and switch names alone)
  "the else of a negated switch": {
    files: (f) =>
      main(`let on = false\nif not on {\n  say "a", instant\n} else {\n${indent(f)}\n}\nexit`),
    at: "f",
  },
  "a switch and false": {
    files: (f) => main(`let debug = true\nif debug and false {\n${indent(f)}\n}\nexit`),
    at: "f",
  },
  "two switches joined by or": {
    files: (f) =>
      main(`let debug = false\nlet verbose = false\nif debug or verbose {\n${indent(f)}\n}\nexit`),
    at: "f",
  },
  "a switch compared with false": {
    files: (f) => main(`let debug = true\nif debug == false {\n${indent(f)}\n}\nexit`),
    at: "f",
  },
};

/** Forms beside the list: the code may run, so its fault stays an error. */
const MAY_RUN: Readonly<Record<string, (f: string) => Files>> = {
  "running code": (f) => main(`${f}\nexit`),
  "after a call that always exits": (f) =>
    main(
      `function quit {\n  exit\n}\nlet k = load "k", default: false\nif k {\n  quit()\n  ${f}\n}\nexit`,
    ),
  "a label a goto reaches": (f) => main(`goto later\nexit\nlabel later\n${f}\nexit`),
  "a parameter every call passes false": (f) =>
    main(`function g(on) {\n  if on {\n${indent(indent(f))}\n  }\n}\ng(false)\nexit`),
  "a switch written again after exit": (f) =>
    main(`let on = false\nif on {\n${indent(f)}\n}\nexit\non = true`),
  "a switch written in an uncalled function": (f) =>
    main(`let on = false\nfunction g {\n  on = true\n}\nif on {\n${indent(f)}\n}\nexit`),
  "a negated loaded name": (f) =>
    main(
      `let debug = load "d", default: false\nif not debug {\n  say "a", instant\n} else {\n${indent(f)}\n}\nexit`,
    ),
  "a loaded name and false": (f) =>
    main(`let debug = load "d", default: true\nif debug and false {\n${indent(f)}\n}\nexit`),
  "a loaded name or a switch": (f) =>
    main(
      `let debug = load "d", default: false\nlet verbose = false\nif debug or verbose {\n${indent(f)}\n}\nexit`,
    ),
  "a loaded name compared with false": (f) =>
    main(`let debug = load "d", default: true\nif debug == false {\n${indent(f)}\n}\nexit`),
  "a global with default:": (f) =>
    main(`global on = false, default: false\nif on {\n${indent(f)}\n}\nexit`),
  "a switch an identity call starts": (f) =>
    main(
      `function ident(x) {\n  return x\n}\nlet off = ident(false)\nif off {\n${indent(f)}\n}\nexit`,
    ),
  "a condition an identity call gives": (f) =>
    main(`function ident(x) {\n  return x\n}\nif ident(false) {\n${indent(f)}\n}\nexit`),
  "a comparison with a list's entry": (f) =>
    main(`if [1].get(0, default: 9) == 2 {\n${indent(f)}\n}\nexit`),
  "a comparison an ask joins": (f) =>
    main(`if (askBoolean("a?") and false) == true {\n${indent(f)}\n}\nexit`),
  "after a loop an identity call counts": (f) =>
    main(`function ident(x) {\n  return x\n}\nrepeat ident(2) {\n  exit\n}\n${f}\nexit`),
  "after a loop over a collection an identity call gives": (f) =>
    main(`function ident(x) {\n  return x\n}\nfor i in ident([1, 2]) {\n  exit\n}\n${f}\nexit`),
  "a branch its types rule out": (f) => main(`let n = 1\nif n is string {\n${indent(f)}\n}\nexit`),
  "the default of a literal list's get": (f) =>
    main(
      `function g: integer {\n${indent(f)}\n  return 1\n}\nlet v = [1, 2].get(0, default: g())\nexit`,
    ),
  "the fallback of a literal's otherwise": (f) =>
    main(`function g: integer {\n${indent(f)}\n  return 1\n}\nlet v = 5 otherwise g()\nexit`),
  "a default every call supplies": (f) =>
    main(
      `function g: integer {\n${indent(f)}\n  return 1\n}\nfunction take(n = g()) {\n  say n, instant\n}\ntake(2)\nexit`,
    ),
};

const project = (files: Files) =>
  Object.entries(files).map(([path, source]) => ({ path, source: `${source}\n` }));

function compiled(
  files: Files,
  globals: readonly string[] = [],
  images?: CompileOptions["images"],
) {
  const result = compileProject(project(files), {
    globals,
    ...(images === undefined ? {} : { images }),
  });
  const of = (severity: string) =>
    result.diagnostics.filter((d) => d.severity === severity).map((d) => d.code);
  const parked = result.diagnostics.filter(
    (d) => d.severity === "warning" && d.message.endsWith(PARKED_SENTENCE),
  );
  return {
    plan: result.plan,
    errors: of("error"),
    parked: parked.map((d) => d.code),
    /** The one-based lines TSV065 reports in the file at `path`. */
    neverRuns: (path: string) =>
      result.diagnostics
        .filter((d) => d.code === "TSV065" && d.path === path)
        .map((d) => d.span.start.line + 1),
  };
}

test("a fault where code cannot run by rule 1.11 is a warning, the script plans, and TSV065 says the code never runs", () => {
  let played = 0;
  for (const [form, { files, at }] of Object.entries(CANNOT_RUN))
    for (const [fault, { code, statement: wrong }] of Object.entries(FAULTS)) {
      const where = `${form} / ${fault}`;
      const written = files(wrong);
      const { plan, errors, parked, neverRuns } = compiled(written);
      assert.deepEqual(errors, [], where);
      assert.notEqual(plan, null, where);
      assert.deepEqual(parked, [code], where);
      played += 1;
      if (at === null) continue;
      const first = wrong.split("\n")[0]!;
      const [path, source] = Object.entries(written).find(([, text]) => text.includes(first))!;
      const line =
        source.split("\n").findIndex((text) => text.trim().startsWith(at === "f" ? first : at)) + 1;
      assert.deepEqual(neverRuns(path), [line], `${where}: TSV065`);
    }
  assert.equal(played, Object.keys(CANNOT_RUN).length * Object.keys(FAULTS).length);
});

test("a fault where code may run stays an error, beside the list: a call that always exits counts as returning", () => {
  let played = 0;
  for (const [form, files] of Object.entries(MAY_RUN))
    for (const [fault, { code, statement: wrong }] of Object.entries(FAULTS)) {
      const at = `${form} / ${fault}`;
      const { plan, errors, parked } = compiled(files(wrong));
      assert.equal(plan, null, at);
      assert.ok(errors.includes(code), `${at}: ${errors.join(" ")}`);
      assert.deepEqual(parked, [], at);
      played += 1;
    }
  assert.equal(played, Object.keys(MAY_RUN).length * Object.keys(FAULTS).length);
});

/**
 * Tests of what a call may bring a function's own code, each with the functions, the calls, and the diagnostics as
 * `line code`. The same calls once more may change none.
 */
const DECIDED_BY_A_CALL: Readonly<
  Record<string, readonly [lines: string, call: string, expected: readonly string[]]>
> = {
  "an option no call fills": [
    "function f(x = null) {\n  if x is integer {\n    say x + 1\n  }\n}",
    "f()",
    [],
  ],
  "a case, of an option the call fills": [
    'function f(x = null) {\n  switch x {\n    case is null {\n      say "a"\n    }\n  }\n}',
    "f(4)",
    [],
  ],
  "a part of an object, through a copy": [
    "function f(o) {\n  let p = o\n  if p.x is integer {\n    say p.x\n  }\n}",
    "f({ x: null })",
    [],
  ],
  "a fallback": [
    'function f(x = null) {\n  let r = x otherwise "a"\n  if r is integer {\n    say r\n  }\n}',
    "f()",
    [],
  ],
  "a fallback of a part, through a copy": [
    "function f(o) {\n  let p = o\n  say p.x otherwise 7\n}",
    "f({ x: 4 })",
    [],
  ],
  "the end of a function with a written result": [
    "function f(x = null): integer {\n  if x is null {\n    return 1\n  }\n}",
    "f()",
    ["1 TSV041"],
  ],
  "a store behind the option's own test": [
    "function f(x = null) {\n  let most = null\n  if x is integer {\n    most = x\n  }\n  if most is null {\n    say 1\n  } else {\n    say most\n  }\n}",
    "f()",
    [],
  ],
  "every kind, each at a test of its own": [
    "function f(x = null): integer {\n  if x is null {\n    return 1\n  }\n  if x is not null {\n    return 2\n  }\n}",
    "f()",
    [],
  ],
  "a part that a written type leaves open": [
    "function f(o: object, xs: list) {\n  if o.a is integer {\n    say 1\n  }\n  if xs[0] is string {\n    say 2\n  }\n}",
    "f({ a: null }, [1])",
    [],
  ],
  "an argument of a form the table does not follow": [
    "function f(x = null) {\n  if x is null {\n    say 1\n  }\n}",
    "f((1..3).toList())",
    [],
  ],
  "a list of another kind, after a test of one": [
    "function f(x = null) {\n  if x is integer[] {\n    say 1\n  } else if x is list {\n    say 2\n  }\n}",
    "f([1])",
    [],
  ],
  "a variable that another function stores": [
    "let kept = null\nfunction keep(x = null) {\n  kept = x\n}\nfunction f {\n  if kept is integer {\n    say kept\n  }\n}",
    "f()\nkeep()",
    [],
  ],
  "a host's variable of which a function sets a part": [
    "function f {\n  if hostValue.a is string {\n    say 1\n  }\n}\nfunction g {\n  hostValue.a = 4\n}",
    "g()\nf()",
    ["2 TSV043", "7 TSV043"],
  ],
  "the same variable, through a function that takes nothing": [
    "let kept = null\nfunction keep(x = null) {\n  kept = x\n}\nfunction read {\n  return kept\n}\nfunction f {\n  let r = read()\n  if r is integer {\n    say r\n  }\n}",
    "keep()\nf()",
    [],
  ],
  "what a call gives back of a value that a loop changes first": [
    "function copy(x = null) {\n  let y = x\n  return y\n}\nfunction f(x = null) {\n  let at = 1\n  repeat 2 {\n    let r = copy(at)\n    if r is null {\n      say 1\n    }\n    at = x\n  }\n}",
    "f(5)",
    [],
  ],
  // what no other call changes
  "a list type that a test ruled out": [
    "function f(x = null): integer {\n  if x is integer[] {\n    return 1\n  }\n  if x is not integer[] {\n    return 2\n  }\n}",
    "f()",
    [],
  ],
  "a kind that a test of an element ruled out": [
    "function f(xs: list): integer {\n  if xs[0] is integer {\n    return 1\n  }\n  if xs[0] is not integer {\n    return 2\n  }\n}",
    "f([null])",
    [],
  ],
  "what calls in a file store, of which the analysis says nothing": [
    "let kept = null\nfunction keep(x = null) {\n  kept = x\n}",
    "keep()\nkeep()\nif kept is integer {\n  say 1\n}",
    [],
  ],
  "a part that a test showed, behind a test of its object": [
    "function f(o) {\n  if o.a is integer {\n    if o is object {\n      if o.a is string {\n        say 1\n      }\n    }\n  }\n}",
    "f({ a: 4 })",
    ["5 TSV065"],
  ],
  "code behind a test that no call passes, said once": [
    "function f(x: integer) {\n  if x is string {\n    if x is integer {\n      say 1\n    }\n  }\n}",
    "f(4)",
    ["3 TSV065"],
  ],
  "what a call that passes the same each time stores": [
    "let mode = 0\nfunction store(x) {\n  mode = x\n}\nfunction f: integer {\n  store(4)\n  if mode is integer {\n    return mode\n  }\n}",
    "f()",
    [],
  ],
  "a kind the written type leaves out, through a copy": [
    "function f(x: integer? = null) {\n  let y = x\n  if y is string {\n    say y\n  }\n}",
    "f()",
    ["4 TSV065"],
  ],
  "a kind an outer test took": [
    "function f(x = null) {\n  if x is string {\n    if x is integer {\n      say x\n    }\n  }\n}",
    "f()",
    ["4 TSV065"],
  ],
  "a kind the function's own store leaves out": [
    'function f(x = null) {\n  x = "${x}"\n  if x is integer {\n    say x\n  }\n}',
    "f()",
    ["4 TSV065"],
  ],
  "null, which a fallback replaces": [
    'function f(x = null) {\n  let r = x otherwise "a"\n  if r is null {\n    say "b"\n  }\n}',
    "f()",
    ["4 TSV065"],
  ],
};

test("a function's own code is judged for every call that may come, with one call as with two (#8235)", () => {
  for (const [what, [lines, call, expected]] of Object.entries(DECIDED_BY_A_CALL))
    for (const calls of [call, `${call}\n${call}`]) {
      const { diagnostics } = compileProject(project(main(`${lines}\n${calls}\nexit`)), {
        globals: ["hostValue"],
      });
      assert.deepEqual(
        diagnostics.map(({ code, span }) => `${span.start.line + 1} ${code}`),
        expected,
        `${what}: ${calls}`,
      );
    }
});

test("what a call in a file gives follows that call, so its exit still ends the file (V30 §17, #8235)", () => {
  const { errors } = compiled(
    main("function pick(x = null) {\n  return x\n}\nlet r = pick()\nif r is null {\n  exit\n}"),
  );
  assert.deepEqual(errors, []);
});

test("an else-if that may run is not code that never runs: the script plans with no TSV065, and a file it starts may run", () => {
  const { plan, errors, neverRuns } = compiled({
    "main.tease":
      'if askBoolean("a?") {\n  say "a", instant\n} else if askBoolean("b?") {\n  call "side.tease"\n}\nexit',
    "side.tease": 'say "b", instant\nend',
  });
  assert.notEqual(plan, null);
  assert.deepEqual([errors, neverRuns("main.tease"), neverRuns("side.tease")], [[], [], []]);
});

test("a user function's argument and a photo's tags, two producers of their own, are warnings where code cannot run, with the codes they have where it runs", () => {
  for (const [what, fault, functions] of [
    ["a user function's argument", 'use("t")', "function use(n: integer) {\n  say n\n}\n"],
    ["a photo's tags", "takePhoto(tags: 3)", ""],
  ] as const) {
    const running = compiled(main(`${functions}${fault}\nexit`));
    const parked = compiled(main(`${functions}if false {\n  ${fault}\n}\nexit`));
    assert.deepEqual([running.plan, parked.errors], [null, []], what);
    assert.notEqual(parked.plan, null, what);
    assert.notDeepEqual(running.errors, [], what);
    assert.deepEqual(parked.parked, running.errors, what);
  }
});

test("a known value's fault is a warning where code cannot run and an error where it runs, whichever rule finds it, and the parked script plans", () => {
  const handle = 'let line = say "a", instant\n';
  for (const [what, code, fault, before = ""] of [
    ["a repeat count", "TSV011", 'repeat -1 { say "x", instant }'],
    ["a list position", "TSV045", "xs.removeAt(-1)", "let xs = [1, 2]\n"],
    ["a text argument", "TSV043", 'say "abc".substring(5), instant'],
    ["an empty list's first", "TSV043", "say [].first, instant"],
    ["a key a dict lacks", "TSV043", 'say dict{"a": 1}["b"], instant'],
    ["a change that is lost", "TSV067", "[1, 2].add(3)"],
    ["a store that is lost", "TSV067", "{ n: 1 }.n = 2"],
    ["an element's store that is lost", "TSV067", '{ n: 1 }["n"] = 2'],
    ["a grouped conversion", "TSV043", 'let n = toNumber(("x"))'],
    ["a date's exact offset", "TSV043", 'let d = toDate("2026-08-11") + (1 calendar day + 2 h)'],
    ["a wait", "TSV011", "wait -5 s"],
    ["a repeat before its file", "TSV036", 'playAudio repeat "a.mp3"'],
    [
      "a finish on endless media",
      "TSV036",
      'playAudio async repeat "a.mp3" {\n    finish { say "x", instant }\n  }',
    ],
    ["a dict key written twice", "TSV007", 'let d = dict{"a": 1, "a": 2}'],
    ["a pick no image matches", "TST002", 'showImage tagged "attic"'],
    ["a list from: no file", "TST006", 'let found = findScripts(from: "attic/*.tease")'],
    ["a written tag", "TST004", 'let photo = takePhoto(tags: ["level: 1", "level: 2"])'],
    ["a step without a result", "TSV050", "say 1e308 * 10, instant"],
    ["a calendar amount that is not whole", "TSV043", "let d = 1.5 calendar months"],
    ["a calendar amount too long to represent", "TSV050", "let d = 1e300 calendar months"],
    ["a regex no search can use", "TSV064", 'say "b".contains(/(?:a??){500}/), instant'],
    ["a built-in's domain", "TSV043", "say chance(101), instant"],
    ["a choice without buttons", "TSV029", "let a = askChoice []"],
    ["a message's markup colour", "TSC008", 'line.text = "[color=blu]x[/color]"', handle],
    ["a say's markup colour", "TSC008", 'say "[color=blu]x[/color]", instant'],
    ["a say's colour option", "TSC008", 'say prose(color: "blu") "x", instant'],
    ["a question's alignment", "TSC008", 'let a = askText prose(align: "diagonal") "x"'],
    ["a question's markup colour", "TSC008", 'let a = askText "[color=blu]x[/color]"'],
    ["a colour stored into a speaker", "TSC008", 'player.color = "blu"'],
    [
      "a save its load does not take",
      "TSV041",
      'save "x" as "k"',
      'let a = load("k", default: 1)\n',
    ],
    ["a load's default handle", "TSV043", 'let a = load("k", default: line)', handle],
    ["a saved handle", "TSV043", 'save line as "k"', handle],
  ] as const) {
    const images = what === "a pick no image matches" ? [] : undefined;
    const running = compiled(main(`${before}${fault}\nexit`), [], images);
    const parked = compiled(main(`${before}if false {\n  ${fault}\n}\nexit`), [], images);
    assert.deepEqual([running.plan, running.errors, running.parked], [null, [code], []], what);
    assert.deepEqual([parked.errors, parked.parked], [[], [code]], what);
    assert.notEqual(parked.plan, null, what);
  }
  // (the right side that a written `false` leaves out, in code that runs)
  const right = compiled(main('let a = false and askBoolean("[color=blu]x[/color]")\nexit'));
  assert.deepEqual([right.plan === null, right.errors, right.parked], [false, [], ["TSC008"]]);
});

test("what rule 1.11 keeps an error also where code cannot run: a default's check, a call's argument and a pattern inside a default, storage declarations, a start value, a transfer's from:, a from: that is no package path, a written type, a speaker's declaration and a name", () => {
  const pick = "function pick(n: integer): integer {\n  return n\n}\n";
  for (const [what, source] of [
    ["a default's check", 'function g(x: integer = "a") {\n  say x, instant\n}\nexit'],
    [
      "a call's argument inside a default",
      `${pick}function story(a: integer = pick("x")) {\n  say a, instant\n}\nexit`,
    ],
    [
      "a storage key's type",
      'let a: integer = load("k", default: 1)\nsay "${a}", instant\nexit\nlet b: string = load("k", default: "x")',
    ],
    [
      "two loads that disagree",
      'let a = load("k", default: 1)\nexit\nlet b = load("k", default: "x")',
    ],
    ["a load without a type", 'exit\nlet a = load("k", default: null)'],
    ["a start value", "exit\nglobal g = false and [true, false].random"],
    ["a transfer's from:", 'exit\ngoto tagged "a", from: "attic/*.tease"'],
    ["a from: outside the package", 'exit\nlet found = findScripts(from: "../x/*.tease")'],
    [
      "a from: inside a default",
      'function g(x = findScripts(from: "attic/*.tease")) {\n  say "a", instant\n}\nexit',
    ],
    ["a speaker's colour", 'exit\nspeaker vera {\n  color: "blu"\n}'],
    ["a name", "exit\nnotYet(3)"],
  ] as const) {
    const { plan, errors, parked } = compiled(main(source));
    assert.equal(plan, null, what);
    assert.notDeepEqual(errors, [], what);
    assert.deepEqual(parked, [], what);
  }
  // (beside a running error, a parked fault is still its warning)
  const both = compiled(main('let title: string = 5\nexit\nlet extra: integer = "no"'));
  assert.deepEqual([both.plan, both.errors, both.parked], [null, ["TSV041"], ["TSV041"]]);
  // (a written type, which stops the analysis, so that nothing is said of the question beside it)
  const stopped = compiled(
    main('exit\nlet u: integer[] | object = [1]\nlet a = askText "[color=blu]x[/color]"'),
  );
  assert.deepEqual([stopped.plan, stopped.errors, stopped.parked], [null, ["TSV075"], []]);
  // (the same argument in the uncalled function's body is a fault where code cannot run)
  const body = compiled(main(`${pick}function story {\n  say pick("x"), instant\n}\nexit`));
  assert.deepEqual([body.plan === null, body.errors, body.parked], [false, [], ["TSV041"]]);
});

test("a parked fault decides nothing for the code that runs: it gets the checks and errors of its twin without the fault", () => {
  for (const [what, plans, parked, twin] of [
    [
      "a proved operand error beside a running check",
      true,
      'let n: integer = hostValue\nsay "${n}", instant\nexit\nfunction f(m) {\n  let r = m - true\n}\nf(4)\nf(5)',
      'let n: integer = hostValue\nsay "${n}", instant\nexit\nfunction f(m) {\n  let r = m - 1234\n}\nf(4)\nf(5)',
    ],
    [
      "the running code's own refusal",
      false,
      "function one: number {\n  return 1\n}\nlet y = [one(), hostValue][0]\nsay y, instant\nexit\nlet t: string = 5",
      "function one: number {\n  return 1\n}\nlet y = [one(), hostValue][0]\nsay y, instant\nexit",
    ],
  ] as const) {
    const withFault = compiled(main(parked), ["hostValue"]);
    const without = compiled(main(twin), ["hostValue"]);
    // (the twin plans with a check, or is refused; a refusal stands alone, without the analysis's diagnostics)
    if (plans) {
      assert.notEqual(without.plan, null, what);
      assert.notDeepEqual(planCheckList(without.plan!), [], what);
      assert.equal(withFault.parked.length, 1, what);
    } else assert.deepEqual([without.plan, without.errors.length > 0], [null, true], what);
    const outcome = ({ plan, errors }: typeof without) => [
      plan === null ? null : planCheckList(plan),
      errors,
    ];
    assert.deepEqual(outcome(withFault), outcome(without), what);
  }
});

// The forms are ones the checker does not cover yet, in a draft that `start` starts; where one is covered, its row
// goes. `refused`: whether the script is refused once the form can run.
const play = (name: string) => `playAudio async "a.mp3" { finish { ${name}.stop() } }`;
const uncalled =
  (code: string) =>
  (start: boolean): Files =>
    main(`function side {\n${indent(code)}\n}\n${start ? "side()" : ""}\nexit`);
const NOT_COVERED = {
  "a union in a list, in an uncalled function": {
    draft: uncalled("let u: integer | string = 1\nlet v = [u]"),
    refused: true,
  },
  "a play whose own name has a type, in a file nothing starts": {
    draft: (start: boolean): Files => ({
      "main.tease": `${start ? 'if hostValue == 1 { goto "side.tease" }' : ""}\nexit`,
      "side.tease": `let clip: media = ${play("clip")}\nexit`,
    }),
    refused: true,
  },
  "an add through parameters, in an uncalled function": {
    draft: (start: boolean): Files =>
      main(
        `function put(xs, x) {\n  xs.add(x)\n  return xs.length\n}\nfunction side {\n  say "\${put([1], 2)}", instant\n}\n${start ? "side()" : ""}\nexit`,
      ),
    refused: false,
  },
} as const;

test("a form the checker does not cover is a warning in a draft that nothing starts, and decides as before once a line starts the draft", () => {
  const refusals = (files: Files): readonly [plans: boolean, severities: readonly string[]] => {
    const { plan, diagnostics } = compileProject(project(files), { globals: ["hostValue"] });
    return [plan !== null, diagnostics.filter((d) => d.code === "TSC014").map((d) => d.severity)];
  };
  for (const [form, { draft, refused }] of Object.entries(NOT_COVERED)) {
    assert.deepEqual(refusals(draft(false)), [true, ["warning"]], form);
    assert.deepEqual(refusals(draft(true)), refused ? [false, ["error"]] : [true, []], form);
  }
});

test("a form the checker does not cover hides no later one that runs, and stays refused in a declaration, where the analysis ends at it, or where code that runs needs what it stands for", () => {
  for (const [what, files] of [
    [
      "a play after a play",
      main(
        `if false { let clip: media = ${play("clip")} }\nlet other: media = ${play("other")}\nexit`,
      ),
    ],
    [
      "a parameter's default",
      main(
        'function pick: integer | string { return 1 }\nfunction side(xs = [pick()]) { say "x", instant }\nexit',
      ),
    ],
    [
      "a load's default, which declares its key's type",
      main('let u: integer | string = 1\nif false { let a = load "k", default: u }\nexit'),
    ],
    [
      "a parse the analysis ends at",
      main(
        'let written: integer[] = [1]\nlet copy = written\nif false { copy = fromJson("[2]", default: [2], files: false) }\nexit',
      ),
    ],
    [
      "a text a running store brings, met first at a read that cannot run",
      main(
        'function f {\n  let a = { inner: { n: 1 } }\n  a = a.inner\n  let bad = { n: "text" }\n  let c = a\n  if false { return c.n }\n  c = bad\n  let total: integer = c.n\n  say "${total}", instant\n}\nf()\nexit',
      ),
    ],
    [
      "a list's check that a call beside it takes away, where only the call cannot run",
      main(
        "function bonus: boolean { return false }\nlet enabled = false\nlet ok = (enabled and bonus()) or (([1, hostValue] + [2])[0] == 1)\nsay ok, instant\nexit",
      ),
    ],
    [
      "a variable's check that a store of outside data takes away, where only that store cannot run",
      main(
        'let count = 6\ncount += hostValue\nsay "count ${count}", instant\nexit\nfunction side {\n  let half = hostValue - 1\n  count = half\n}',
      ),
    ],
  ] as const) {
    const { plan, errors } = compiled(files, ["hostValue"]);
    assert.deepEqual([plan, errors], [null, ["TSC014"]], what);
  }
});

test("a form that the answers per call cover is not called one the checker does not cover, also where it cannot run", () => {
  const { plan, diagnostics } = compileProject(
    project(
      main(
        'let z: integer[] = load "k", default: []\nfunction same(x) {\n  let y = x\n  return y\n}\nsame("a")\nif false { save [same(1)] as "k" }\nexit',
      ),
    ),
  );
  assert.notEqual(plan, null);
  assert.ok(!diagnostics.some((d) => d.code === "TSC014"));
});

test("a form in a draft that nothing covers leaves a running function its answers per call", () => {
  const { plan, diagnostics } = compileProject(
    project(
      main(
        'function side {\n  return 1\n  return "x"\n}\nfunction twice(p) {\n  let local = p\n  say local + local, instant\n}\ntwice(3)\ntwice("x")\nexit',
      ),
    ),
  );
  assert.notEqual(plan, null);
  assert.deepEqual(
    diagnostics.filter((d) => d.code !== "TSV065").map((d) => `${d.severity} ${d.code}`),
    ["warning TSC014"],
  );
});
