/**
 * The new type checker (`src/type-inference/checker/`, ADR 0033), held against the language's rules and against itself.
 *
 * Every change runs this file as it is. A larger run, before a review and at the end of a piece, takes more random
 * scripts, `TEASESCRIPT_CHECKER_SCRIPTS=1500`, others, `TEASESCRIPT_CHECKER_FROM=10000`, and more orders of the work,
 * `TEASESCRIPT_CHECKER_ORDERS=42`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { limits } from "../../../src/type-inference/checker/choices.js";
import { type Choice, Choosing } from "../../../src/type-inference/checker/choosing.js";
import type { Listener } from "../../../src/type-inference/checker/tracing.js";
import { brokenLaws } from "./laws.js";
import { onRandomScripts } from "./random-scripts.js";
import { scripts } from "./scripts.js";
import { SolveLaws } from "./solve-laws.js";
import { firstDifference, Trace } from "./tracer.js";
import { type Cost, workedOut } from "./worked-out.js";

test("the rules of values keep their laws", () => {
  assert.deepEqual(
    [...brokenLaws(Number(process.env["TEASESCRIPT_CHECKER_FROM"] ?? 0) + 1, 1_500)],
    [],
  );
});

const ORDERS = Number(process.env["TEASESCRIPT_CHECKER_ORDERS"] ?? 5);
/**
 * The orders of the work that change what is said of a script, with the first choice or value that went another way there, and
 * the laws of a solve that did not hold.
 */
function faultsOfOrder(source: string, globals: readonly string[]): readonly string[] {
  const saidIn = (order: number, listener: Listener | null = null): string =>
    JSON.stringify(workedOut(source, globals, order, listener).said);
  const laws = new SolveLaws();
  const own = saidIn(0, laws);
  const faults = [...laws.broken];
  const other = Array.from({ length: ORDERS }, (_, i) => i + 1).find(
    (order) => saidIn(order) !== own,
  );
  if (other === undefined) return faults;
  const [here, there] = [new Trace(), new Trace()];
  saidIn(0, here);
  saidIn(other, there);
  return [
    ...faults,
    `order ${other} gives other messages: ${firstDifference(here, there) ?? NO_CAUSE}`,
  ];
}
const NO_CAUSE = "nothing that is recorded differs";
test("a script gets the same messages in any order of the work", async () => {
  const faults = scripts().flatMap(({ name, source, globals }) =>
    faultsOfOrder(source, globals).map((fault) => `${name}: ${fault}`),
  );
  assert.deepEqual(faults, []);
  await onRandomScripts((source) => faultsOfOrder(source, ["page"]));
  assert.deepEqual(faultsOfOrder(MANY_STARTS, []), []);
});

/** Functions that lead to themselves and store what they get. The line inside is the first that calls them, whatever comes from outside. */
const PUTS = {
  "the call stands first": `function put(p) {\n  if askChoice("Again?") { put(p) }\n  slot = p\n}\n@`,
  "the store stands first": `function put(p) {\n  slot = p\n  if askChoice("Again?") { put(p) }\n}\n@`,
  "through another function": `function relay(p) { put(p) }\nfunction put(p) {\n  slot = p\n  if askChoice("Again?") { relay(p) }\n}\n@`,
  "another function stores": `function put(p) {\n  if askChoice("Again?") { put(p) }\n  keep(p)\n}\nfunction keep(x) { slot = x }\n@`,
  "in a list": `function put(p) {\n  if askChoice("Again?") { put(p) }\n  slot = [p]\n}\n@`,
  "called above it": `@function put(p) {\n  if askChoice("Again?") { put(p) }\n  slot = p\n}\n`,
};
// Neither another order of the work nor the laws of an order see that the wrong one of two goes first: exchanged calls do.
test("where a function that calls itself stores what two calls bring, the first call in the text gives the type (ADR 0021 rule 1.6)", () => {
  for (const [name, script] of Object.entries(PUTS))
    for (const [first, second, type] of [
      ["7", `"a"`, "a whole number (integer)"],
      [`"a"`, "7", "text (string)"],
    ] as const) {
      const source = `let slot = null\n${script.replace("@", `put(${first})\nput(${second})\n`)}exit\n`;
      const said = workedOut(source, []).said.map(({ message }) => message);
      const holds = name === "in a list" ? `a list of ${type}` : type;
      assert.ok(
        said.length === 1 && said[0]!.startsWith(`'slot' holds ${holds}`),
        `${name}: ${said.join()}`,
      );
    }
});

/** A function that begins in 40 ways, of which each has a number in `b` where `a` is one: more than 32 share a start, and lose that. */
const manyStarts = (calls: readonly [aNumber: string, aNull: string], end: string): string =>
  [
    ...[..."abcdefg"].map((name) => `let ${name} = null`),
    ...Array.from({ length: 160 }, (_, way) => way)
      .filter((way) => way % 4 === 0 || way % 4 === 3)
      .slice(0, 40)
      .map(
        (way) =>
          `${[..."abcdefg"].map((name, i) => `${name} = ${((way >> i) & 1) === 1 ? "1 + 1" : "null"}`).join("\n")}\n${calls[way % 4 === 3 ? 0 : 1]}`,
      ),
    `function use: integer | string | null {\n${[..."cdefg"].map((name) => `  if ${name} == null { say "x" }`).join("\n")}\n${end}\n}`,
    "exit\n",
  ].join("\n");
test("where calls share a start, what stands in a variable at a call still says which ways it does not go", () => {
  const source = manyStarts(
    ["say use() + 1", `say use() + "y"`],
    `  if a == null { return "none" }\n  return 1`,
  );
  assert.deepEqual(workedOut(source, []).said, []);
});
const MANY_STARTS = manyStarts(["use()", "use()"], "  if a != null { say b + 1 }");
/** For each kind of choice a fault in one, on a script of which it changes the messages, and how the record names it. */
type Plant<K extends Choice["kind"]> = readonly [
  source: string,
  /** What is done instead of a choice, of those that are made with it. */
  fault: (
    choice: Extract<Choice, { kind: K }>,
    step: readonly Choice[],
    choosing: Choosing,
  ) => readonly Choice[],
  names: RegExp,
];
const PLANTS: { readonly [K in Choice["kind"]]: Plant<K> } = {
  "a call makes a kind": [
    `give(1)\ngive("a")\nfunction give(x) { let n: integer = x }\nexit\n`,
    (own, [first]) => [first?.kind === own.kind ? { ...own, makes: first.makes } : own],
    /a call makes a kind: the call at 2:1 in the file/,
  ],
  "calls share a start": [MANY_STARTS, () => [], /calls share a start: use\(\)/],
  "a place is opened": [
    `let a = null\nlet b = null\nwhile askChoice("More?") {\n  a = b\n  b = a\n  if askChoice("One?") { a = 1 }\n  if askChoice("Word?") { b = "x" }\n}\nexit\n`,
    (own, [first]) => (own === first ? [own] : []),
    /a place is opened: 'b' of 2:1 in the file/,
  ],
  "a store settles a place": [
    `let a = null\nif askChoice("One?") { a = 1 }\nif askChoice("Word?") { a = "x" }\nexit\n`,
    (own, _, choosing) => {
      const by = choosing.openOf(own.place)!.all.at(-1)!;
      return [{ ...own, by, kinds: by.value }];
    },
    /a store settles a place: 'a' of 1:1 in the file at level 0 to <string1>/,
  ],
  "a place gets the items on which its stores agree": [
    `let rows = [[1]]\nrows = 5\nsay "\${rows}"\nexit\n`,
    () => [],
    /a place gets the items on which its stores agree/,
  ],
  "a place is given up": [
    `let seat = null
let classCode = null
function markGuest { seat = "guest" }
function book { classCode = 1 }
let candidate = null
if askChoice("Preview?") { candidate = "test" }
book()
classCode = candidate
if candidate != null { markGuest() }
seat = 2
say seat
exit
`,
    () => [],
    /a place is given up/,
  ],
  "a call never comes back": [
    `again()\nfunction again {\n  again()\n  let n: integer = "a"\n}\nexit\n`,
    () => [],
    /a call never comes back: again\(\)/,
  ],
  "a block finds this in a parameter": [
    `function warmUp(reps) {\n  showPermanentButton "Harder" {\n    reps += 1\n    repeat "a" { say "x" }\n  }\n}\nexit\n`,
    () => [],
    /a block finds this in a parameter: 'reps' of warmUp\(/,
  ],
};
/** Works something out with this fault in each choice of a kind. */
function withFault<T>(
  kind: string,
  fault: (choice: never, step: readonly Choice[], choosing: Choosing) => readonly Choice[],
  work: () => T,
): T {
  const { does } = Choosing.prototype;
  Choosing.prototype.does = function (step) {
    const own = step.flatMap((choice) => {
      if (choice.kind !== kind) return [choice];
      // EVIDENCE: fixture: `PLANTS` holds each fault under the kind of the choices that it takes.
      return fault(choice as never, step, this);
    });
    return does.call(this, own);
  };
  try {
    return work();
  } finally {
    Choosing.prototype.does = does;
  }
}
test("the record names the choice that went another way", () => {
  const faults = Object.entries(PLANTS).flatMap(([kind, [source, fault, names]]) => {
    const [here, there] = [new Trace(), new Trace()];
    const own = workedOut(source, ["page"], 0, here).said;
    const other = withFault(kind, fault, () => workedOut(source, ["page"], 0, there).said);
    const named = firstDifference(here, there) ?? NO_CAUSE;
    return [
      ...(JSON.stringify(own) === JSON.stringify(other)
        ? [`${kind}: the messages stay the same`]
        : []),
      ...(names.test(named) ? [] : [`${kind}: ${named}`]),
    ];
  });
  assert.deepEqual(faults, []);
});

/** Whether a script has an error, or null where the checker does not take a form of it. */
function hasError(source: string, globals: readonly string[]): boolean | null {
  const { said, isTaken } = workedOut(source, globals);
  return isTaken ? said.some(({ severity }) => severity === "error") : null;
}
/** What comes out where only so many ways and choices are followed (docs/RESOURCE-LIMITS.md, `compiler.checker-choices`). */
function atMost<T>(most: number, work: () => T): T {
  const { choices, ways } = limits;
  Object.assign(limits, { choices: most, ways: most });
  try {
    return work();
  } finally {
    Object.assign(limits, { choices, ways });
  }
}
test("where a limit forgets how a value came, a right script gets no error", async () => {
  const faultsOf = (source: string, globals: readonly string[]): readonly string[] =>
    hasError(source, globals) === false
      ? [1, 2]
          .filter((most) => atMost(most, () => hasError(source, globals)) === true)
          .map((most) => `with limits of ${most} it has an error`)
      : [];
  const faults = scripts().flatMap(({ name, source, globals }) =>
    faultsOf(source, globals).map((fault) => `${name}: ${fault}`),
  );
  assert.deepEqual(faults, []);
  await onRandomScripts((source) => faultsOf(source, ["page"]));
});

test("where a limit forgets how a value came, a line that stops a play is still told", () => {
  const faults = scripts().flatMap(({ name, source, globals, plays }) => {
    const told = (): ReadonlySet<number> =>
      new Set(workedOut(source, globals).said.map(({ span }) => span.start.line + 1));
    const all = told();
    const stops = plays.flatMap((play) => play.stops?.lines.filter((line) => all.has(line)) ?? []);
    if (stops.length === 0) return [];
    return [1, 2].flatMap((most) => {
      const left = atMost(most, told);
      return stops.filter((line) => !left.has(line)).map((line) => `${name}: ${line} at ${most}`);
    });
  });
  assert.deepEqual(faults, []);
});

test("where a limit may have made up the way to the first store, no store decides what the place holds", () => {
  const source = `let row = []
let last = 1
while askChoice("More?") { last = [row] }
showPermanentButton "Fill" { row = [2] }
row = [[]]
exit
`;
  const onLine5 = (): readonly string[] =>
    workedOut(source, [])
      .said.filter(({ span }) => span.start.line === 4)
      .map(({ message }) => message);
  assert.match(onLine5().join(), /^'row' holds a list of a whole number/);
  assert.match(atMost(1, onLine5).join(), /which of them comes first cannot be told/);
});

test("a right random script stays right without a written type that its first value shows", () =>
  onRandomScripts((source) => {
    const isWrong = hasError(source, ["page"]);
    if (isWrong === null) return null;
    const lines = source.split("\n");
    const shown = lines.flatMap((line, at) => (SHOWN.test(line) ? [at] : []));
    if (shown.length === 0 || isWrong) return [];
    return shown.flatMap((at) => {
      const without = lines.with(at, lines[at]!.replace(SHOWN, "$1$3")).join("\n");
      return hasError(without, ["page"]) === true
        ? [`without the type of line ${at + 1} it has an error`]
        : [];
    });
  }));
const SHOWN =
  /^( *(?:let|global|const) \w+)(: integer|: string|: integer\[\])( = (?:\d+|"\w+"|\[\d+\]))$/;

test("a message remembers which doubt it is about and which call brings that in (owner decision 40)", () => {
  const { said } = workedOut(
    `let v = null
if askChoice("Q?") { v = 1 }
say v + 1
say page + 1
function count(n) { repeat n { say "x" } }
count("a")
count(1.5)
exit
`,
    ["page"],
  );
  assert.deepEqual(
    said.map(({ span, doubt, cause }) => [
      span.start.line + 1,
      doubt,
      cause && cause.start.line + 1,
    ]),
    [
      [3, "null", null],
      [4, "outside", null],
      [5, "kind", 6],
    ],
  );
});

const many = (count: number, line: (i: number) => string): string =>
  Array.from({ length: count }, (_, i) => line(i)).join("\n");
/** Units of work, solves and kinds of call, each by itself. */
type Costs = readonly [work: number, solves: number, kinds: number];
const costsOf = (source: string): Costs => {
  const { work, solves, kinds }: Cost = workedOut(`${source}\nexit\n`, []).cost;
  return [work, solves, kinds];
};
/** Scripts that grow in one way each, with what they cost at 80 and at 160: about twice as much, but for the last three. */
const SHAPES: Readonly<
  Record<string, readonly [once: Costs, twice: Costs, shape: (n: number) => string]>
> = {
  "functions that call the next": [
    [734, 1, 82],
    [1_454, 1, 162],
    (n) =>
      `let x = f${n}(1)\nfunction f0(p) { return p }\n${many(n, (i) => `function f${i + 1}(p) { return f${i}(p) }`)}`,
  ],
  "buttons that share a variable": [
    [3_078, 1, 81],
    [6_143, 1, 161],
    (n) =>
      `let v = 0\n${many(n, (i) => `showPermanentButton "B${i}" { v = v + 1 }\nwait 1 s\nsay "\${v}"`)}`,
  ],
  "helpers that change a variable": [
    [2_805, 1, 81],
    [5_601, 1, 161],
    (n) =>
      `let v = 0\n${many(n, (i) => `f${i}(${i})\nfunction f${i}(p) { v = v + p\n  say "\${v}" }`)}`,
  ],
  "a quiz with its score in a helper": [
    [2_984, 1, 2],
    [5_941, 1, 2],
    (n) =>
      `let score = 0\n${many(n, (i) => `if askChoice("Q${i}") { add(1) } else { add(0) }\nsay "\${score}"`)}\nfunction add(p) { score = score + p }`,
  ],
  "screens that lead to the ones beside them": [
    [5_875, 1, 241],
    [11_695, 1, 481],
    (n) =>
      `let v = 0\ns0()\n${many(n, (i) => `function s${i} { v = v + 1\n  showPermanentButton "On ${i}" { s${(i + 1) % n}() }\n  showPermanentButton "Back ${i}" { s${(i + n - 1) % n}() } }`)}`,
  ],
  "a union that is handed on and comes back to the first": [
    [1_009, 1, 1],
    [2_006, 1, 1],
    (n) =>
      `let v: integer | string = 1\nif askChoice("Q") { v = "a" }\nlet v0 = v\n${many(n, (i) => `let v${i + 1} = v${i}\nif askChoice("Q${i}") { v${i + 1} = 1 }`)}\nv0 = v${n}`,
  ],
  "lists that get an item of their own back": [
    [1_542, 1, 1],
    [3_074, 1, 1],
    (n) =>
      `let all: (integer | string)[] = [1, "a"]\nlet q = askChoice("Q")\n${many(n, (i) => `let own${i} = all\nlet one${i} = own${i}[0]\nif q { own${i} = [one${i}] }`)}`,
  ],
  "mistakes that have nothing to do with each other": [
    [817, 2, 1],
    [1_625, 2, 1],
    (n) => many(n, (i) => `let v${i} = 0\nv${i} = "a"`),
  ],
  "one loop with many lines": [
    [2_119, 1, 1],
    [4_214, 1, 1],
    (n) =>
      `let v = 0\nlet w = 0\nwhile askChoice("Q") {\n${many(n, (i) => `v = w + ${i}\nw = v + 1`)}\n}`,
  ],
  "one variable that hangs on many answers": [
    [1_557, 1, 1],
    [3_126, 1, 1],
    (n) =>
      `let mood: string? = "s"\n${many(n, (i) => `let f${i} = askChoice("Q${i}")\nif f${i} { mood = null }`)}\n${many(n, (i) => `if f${i} { say "Yes" } else { let n${i} = mood }`)}`,
  ],
  "one helper called with many kinds": [
    [787, 1, 11],
    [1_386, 1, 11],
    (n) =>
      `${many(n, (i) => `f(${"[".repeat((i % 5) + 1)}${i % 2 === 0 ? '"a"' : 1}${"]".repeat((i % 5) + 1)})`)}\nfunction f(p) { let q = p\n  return q }`,
  ],
  "a list that takes itself in": [
    [684, 1, 1],
    [1_355, 1, 1],
    (n) => `let xs = []\n${many(n, (i) => `xs = [${i}, xs[0]]`)}`,
  ],
  "two flags that are asked in turn, with a copy each time": [
    [1_011, 1, 1],
    [2_009, 1, 1],
    (n) =>
      `let a = askChoice("A?")\nlet b = askChoice("B?")\nlet xs = []\n${many(n, (i) => `if ${i % 2 === 0 ? "a" : "b"} { xs = [${i}]\n  let y${i} = xs }`)}`,
  ],
  "copies of copies": [
    [289, 1, 1],
    [572, 1, 1],
    (n) => `let x0 = [1]\n${many(n, (i) => `let x${i + 1} = x${i}`)}`,
  ],
  // (no earlier button names a later variable, so no stop asks which of them a button may find not made yet)
  "chapters with a variable and a button each": [
    [3_606, 1, 81],
    [7_206, 1, 161],
    (n) =>
      many(
        n,
        (i) =>
          `let v${i} = 0\nshowPermanentButton "B${i}" { v${i} += 1 }\nsay "\${v${i}}"\nwait 1 s`,
      ),
  ],
  // (the first button names them all, and only the first stop behind it asks which are made)
  "a reset button before the scores that it zeroes": [
    [4_294, 1, 83],
    [8_563, 1, 163],
    (n) =>
      [
        'showPermanentButton "Reset" { reset() }',
        many(n, (i) => `let s${i} = ${i}`),
        many(n, (i) => `showPermanentButton "Add ${i}" { s${i} += 1 }\nwait 1 s`),
        "function reset {",
        many(n, (i) => `s${i} = 0`),
        "}",
      ].join("\n"),
  ],
  // (each line opens the whole list)
  "a list deeper on each line": [
    [3_113, 1, 1],
    [11_619, 1, 1],
    (n) => `let x0 = [1]\n${many(n, (i) => `let x${i + 1} = [x${i}]`)}`,
  ],
  // (each call hands on all that the function changes, so twice of both is four times the work)
  "a reset of many variables that is called as often": [
    [15_049, 1, 2],
    [57_691, 1, 2],
    (n) =>
      `${many(n, (i) => `let v${i} = 0`)}\nfunction reset {\n${many(n, (i) => `v${i} = 1`)}\n}\n${many(n, () => "reset()")}`,
  ],
  // (each of them, here one for every eight, takes two solves of its own over the whole script)
  "variables whose stores disagree": [
    [15_403, 21, 21],
    [61_254, 41, 41],
    (n) =>
      many(
        n / 8,
        (i) =>
          `let v${i} = null\nshowPermanentButton "A${i}" { v${i} = 1 }\nshowPermanentButton "B${i}" { v${i} = "a" }\nsay "\${v${i}}"`,
      ),
  ],
};
test("each shape of script costs just what it did", () => {
  const rows = Object.entries(SHAPES);
  assert.deepEqual(
    rows.map(([name, [, , shape]]) => [name, costsOf(shape(80)), costsOf(shape(160))]),
    rows.map(([name, [once, twice]]) => [name, once, twice]),
  );
});

/** Functions that call themselves with their own arguments: each step on the way could be a kind of call of its own. */
const RECURSIONS: Readonly<Record<string, readonly [costs: Costs, source: string]>> = {
  "hands its arguments on the other way round": [
    [2_550, 1, 5],
    `f([[5]], null)
function f(a, b) {
  if askChoice("Q?") { a = f([[5]], b) }
  for each in b { return }
  if askChoice("Q?") { return f(b, a) }
  return [[0]]
}`,
  ],
  "puts them a list deeper": [
    [483, 1, 4],
    `f("key", "lamp")
function f(a, b) {
  if askChoice("Q?") { f([a], [b]) }
  if askChoice("Q?") { f([b], [a]) }
}`,
  ],
  // (known only as deep as the text goes, also in the body: else what it gives back never comes to an end)
  "gives it back a list deeper": [
    [182, 1, 4],
    `f(0)
function f(p) {
  if askChoice("Q?") { f([p]) }
  return [p]
}`,
  ],
  // (two kinds of call, whatever became of them on the way: taken for one, a turn said less than the one before it)
  "leaves a parameter out in one call and not in another": [
    [8_308, 6, 5],
    `f(6)
function f(p, q = 6) {
  showPermanentButton "B" { p = "s" }
  if askChoice("Q?") { f(p) }
  f(p)
  f(p, 1)
}`,
  ],
};
test("a function that calls itself is worked out for few kinds of call", () => {
  const rows = Object.entries(RECURSIONS);
  assert.deepEqual(
    rows.map(([name, [, source]]) => [name, costsOf(source)]),
    rows.map(([name, [costs]]) => [name, costs]),
  );
});
