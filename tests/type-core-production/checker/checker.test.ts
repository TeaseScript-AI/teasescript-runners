/**
 * The new type checker (`src/type-inference/checker/`, ADR 0033), held against the language's rules and against itself.
 *
 * Every change runs this file as it is. A larger run, before a review and at the end of a piece, takes more random
 * scripts, `TEASESCRIPT_CHECKER_SCRIPTS=1500`, others, `TEASESCRIPT_CHECKER_FROM=10000`, and more orders of the work,
 * `TEASESCRIPT_CHECKER_ORDERS=42`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { brokenLaws } from "./laws.js";
import { onRandomScripts } from "./random-scripts.js";
import { scripts } from "./scripts.js";
import { workedOut } from "./worked-out.js";

test("the rules of values keep their laws", () => {
  assert.deepEqual(
    [...brokenLaws(Number(process.env["TEASESCRIPT_CHECKER_FROM"] ?? 0) + 1, 1_500)],
    [],
  );
});

const ORDERS = Number(process.env["TEASESCRIPT_CHECKER_ORDERS"] ?? 5);
/** The orders of the work that change what is said of a script. */
function faultsOfOrder(source: string, globals: readonly string[]): readonly string[] {
  const saidIn = (order: number): string => JSON.stringify(workedOut(source, globals, order).said);
  const own = saidIn(0);
  const others = Array.from({ length: ORDERS }, (_, i) => i + 1).filter(
    (order) => saidIn(order) !== own,
  );
  return others.length > 0 ? [`the orders ${others.join(", ")} give other messages`] : [];
}
test("a script gets the same messages in any order of the work", async () => {
  const faults = scripts().flatMap(({ name, source, globals }) =>
    faultsOfOrder(source, globals).map((fault) => `${name}: ${fault}`),
  );
  assert.deepEqual(faults, []);
  await onRandomScripts((source) => faultsOfOrder(source, ["page"]));
});

test("a right random script stays right without a written type that its first value shows", () =>
  onRandomScripts((source) => {
    const hasError = (text: string): boolean =>
      workedOut(text, ["page"]).said.some(({ severity }) => severity === "error");
    const lines = source.split("\n");
    const shown = lines.flatMap((line, at) => (SHOWN.test(line) ? [at] : []));
    if (shown.length === 0 || hasError(source)) return [];
    return shown.flatMap((at) => {
      const without = lines.with(at, lines[at]!.replace(SHOWN, "$1$3")).join("\n");
      return hasError(without) ? [`without the type of line ${at + 1} it has an error`] : [];
    });
  }));
const SHOWN =
  /^( *(?:let|global|const) \w+)(: integer|: string|: integer\[\])( = (?:\d+|"\w+"|\[\d+\]))$/;

test("a message remembers which doubt it is about and which call brings that in (owner decision 40)", () => {
  const { said } = workedOut(
    `let v = null
if askBoolean("Q?") { v = 1 }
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
/** Scripts that grow in one way each, with what they cost at 80 and at 160 in the unit of the work limit. */
const SHAPES: Readonly<
  Record<string, readonly [once: number, twice: number, shape: (n: number) => string]>
> = {
  "functions that call the next": [
    573,
    1_732,
    (n) =>
      `let x = f${n}(1)\nfunction f0(p) { return p }\n${many(n, (i) => `function f${i + 1}(p) { return f${i}(p) }`)}`,
  ],
  "buttons that share a variable": [
    11_483,
    42_163,
    (n) =>
      `let v = 0\n${many(n, (i) => `showPermanentButton "B${i}" { v = v + 1 }\nwait 1 s\nsay "\${v}"`)}`,
  ],
  "helpers that change a variable": [
    1_686,
    3_366,
    (n) =>
      `let v = 0\n${many(n, (i) => `f${i}(${i})\nfunction f${i}(p) { v = v + p\n  say "\${v}" }`)}`,
  ],
  "a quiz with its score in a helper": [
    1_776,
    3_536,
    (n) =>
      `let score = 0\n${many(n, (i) => `if askBoolean("Q${i}") { add(1) } else { add(0) }\nsay "\${score}"`)}\nfunction add(p) { score = score + p }`,
  ],
  "screens that open the next": [
    1_610,
    3_210,
    (n) =>
      `let v = 0\ns0()\n${many(n, (i) => `function s${i} { v = v + 1\n  showPermanentButton "Go ${i}" { s${(i + 1) % n}() } }`)}`,
  ],
  "one loop with many lines": [
    1_939,
    3_859,
    (n) =>
      `let v = 0\nlet w = 0\nwhile askBoolean("Q") {\n${many(n, (i) => `v = w + ${i}\nw = v + 1`)}\n}`,
  ],
  "one helper called with many kinds": [
    902,
    1_702,
    (n) =>
      `${many(n, (i) => `f(${"[".repeat((i % 5) + 1)}${i % 2 === 0 ? '"a"' : 1}${"]".repeat((i % 5) + 1)})`)}\nfunction f(p) { let q = p\n  return q }`,
  ],
  "a list that takes itself in": [
    968,
    1_928,
    (n) => `let xs = []\n${many(n, (i) => `xs = [${i}, xs[0]]`)}`,
  ],
  "two flags that are asked in turn, with a copy each time": [
    1_156,
    2_276,
    (n) =>
      `let a = askBoolean("A?")\nlet b = askBoolean("B?")\nlet xs = []\n${many(n, (i) => `if ${i % 2 === 0 ? "a" : "b"} { xs = [${i}]\n  let y${i} = xs }`)}`,
  ],
  "copies of copies": [328, 648, (n) => `let x0 = [1]\n${many(n, (i) => `let x${i + 1} = x${i}`)}`],
  "a list deeper on each line": [
    488,
    968,
    (n) => `let x0 = [1]\n${many(n, (i) => `let x${i + 1} = [x${i}]`)}`,
  ],
  // (each call hands on all that the function changes, so twice of both is four times the work)
  "a reset of many variables that is called as often": [
    7_282,
    27_362,
    (n) =>
      `${many(n, (i) => `let v${i} = 0`)}\nfunction reset {\n${many(n, (i) => `v${i} = 1`)}\n}\n${many(n, () => "reset()")}`,
  ],
};
test("each shape of script costs just what it did", () => {
  const costs = Object.entries(SHAPES).map(([name, [, , shape]]) => {
    const workOf = (n: number): number => workedOut(`${shape(n)}\nexit\n`, []).work;
    return [name, workOf(80), workOf(160)];
  });
  assert.deepEqual(
    costs,
    Object.entries(SHAPES).map(([name, [once, twice]]) => [name, once, twice]),
  );
});

/** Functions that call themselves with their own arguments: each step on the way could be a kind of call of its own. */
const ROUNDS: Readonly<Record<string, readonly [work: number, source: string]>> = {
  "hands its arguments on the other way round": [
    1_000,
    `f([[5]], null)
function f(a, b) {
  if askBoolean("Q?") { a = f([[5]], b) }
  for each in b { return }
  if askBoolean("Q?") { return f(b, a) }
  return [[0]]
}`,
  ],
  "puts them a list deeper": [
    168,
    `f("key", "lamp")
function f(a, b) {
  if askBoolean("Q?") { f([a], [b]) }
  if askBoolean("Q?") { f([b], [a]) }
}`,
  ],
};
test("a function that calls itself is worked out for few kinds of call", () => {
  assert.deepEqual(
    Object.entries(ROUNDS).map(([name, [, source]]) => [
      name,
      workedOut(`${source}\nexit\n`, []).work,
    ]),
    Object.entries(ROUNDS).map(([name, [work]]) => [name, work]),
  );
});
