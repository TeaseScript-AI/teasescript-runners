import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { CompileOptions } from "../../src/compiler.js";
import { CoreProgram } from "../../src/type-inference/core/program.js";
import { Values } from "../../src/type-inference/core/values.js";
import { SWEEP } from "../helpers/sweep.js";
import type { SourceFile } from "../helpers/type-core-analysis.js";
import { emptyAnswers, type NoRun } from "../helpers/type-core/empty-answers.js";
import { readFixture } from "../helpers/type-core/type-core-fixture.js";

// An answer of the checker that holds nothing, on a line that may run, is right only where no run comes or where the
// compiler says something; what it lost without a word lets a wrong value pass (`empty-answers.ts`, #8088).
//
// A script that fails here lost a value. Find the answer named beside it and let it say what it did not work out: an
// `unknown` item gives the reader its warning and its check. A row goes into `KNOWN` only with the issue that ends it.

/** What a script's empty answers come to: each explained or told, none empty (`answered`), or the losses named. */
type Holds =
  NoRun | "told" | "answered" | { readonly lost: readonly string[]; readonly issue: number };

const lost = (issue: number, ...what: string[]): Holds => ({ lost: what, issue });

const RETURNS = "function f(x) {\n  let k: integer = x\n";

const WITNESSES: readonly (readonly [string, string, Holds])[] = [
  // An empty answer that is right.
  ["a function that returns", `${RETURNS}}\nf(2)\nexit\n`, "answered"],
  [
    "a call nothing returns from",
    'function leave {\n  exit\n}\nlet n = leave()\nsay "no"\n',
    "never returns",
  ],
  [
    "a function whose every way calls itself",
    'function f {\n  return f()\n}\nsay "${f()}"\nexit\n',
    "never returns",
  ],
  [
    "a loop over an empty list",
    "let xs: list[string] = []\nfor x in xs {\n  say x\n}\nexit\n",
    "nothing to go through",
  ],
  [
    "a member in a loop over a list started empty",
    "let xs = []\nfor x in xs {\n  say x.length\n}\nexit\n",
    "nothing to go through",
  ],
  [
    "an element of an element of an empty list",
    'function f(x: list[list[list[list[list[list[list[list[list[integer]]]]]]]]]) {\n  for a in x {\n    say "${a[0][0][0][0][0][0][0][0] + 1}"\n  }\n}\nf([])\nexit\n',
    "nothing to go through",
  ],
  [
    "a null test that leaves nothing",
    'let n: integer? = 5\nif n == null {\n  say "${n}"\n}\nexit\n',
    "tested away",
  ],
  [
    "a type test that leaves nothing",
    'let s = "a"\nif s is integer {\n  say "${s}"\n}\nexit\n',
    "tested away",
  ],
  ["an operator that has no answer", 'let s = "a"\nsay "${s - 1}"\nexit\n', "told"],
  [
    "an operator in a function that a call gives a text",
    'function less(x) {\n  return x - 1\n}\nsay "${less("a")}"\nexit\n',
    "told",
  ],
  [
    "a wrong value in a function's timer",
    'let purse = 5\nfunction spend(p) {\n  timer async 1 s {\n    say "${purse - p}"\n  }\n}\nspend("x")\nwait 2 s\nexit\n',
    "told",
  ],
  ["a member a value does not have", 'let n = 5\nsay "${n.length}"\nexit\n', "told"],
  ["a loop over a whole number", 'for x in 5 {\n  say "${x}"\n}\nexit\n', "nothing to go through"],
  // Values that must have an answer, each in a form the checker reads by a way of its own.
  [
    "a return inside a loop",
    'function f {\n  for i in 1..3 {\n    return i\n  }\n  return null\n}\nfunction g {\n  while true {\n    return "a"\n  }\n}\nlet t = g()\nsay t\nexit\n',
    "answered",
  ],
  [
    "a loop inside a loop",
    'for a in [[1, 2], [3]] {\n  for b in a {\n    say "${b + 1}"\n  }\n}\nexit\n',
    "answered",
  ],
  [
    "a parameter that only its default fills",
    'function f(x = 2) {\n  say "${x + 1}"\n}\nf()\nexit\n',
    "answered",
  ],
  [
    "an argument given by name, beside one by position",
    'function f(x, y = 1) {\n  say "${x} ${y}"\n}\nf(1)\nf(2, y: "a")\nexit\n',
    "answered",
  ],
  [
    "outside data after a null test",
    'let v = hostValue\nif v != null {\n  say "${v}"\n}\nexit\n',
    "answered",
  ],
  ["a dict's length", 'let d = dict{a: 1}\nlet n = d.length\nsay "${n}"\nexit\n', "answered"],
  [
    "a duration, a sum of two and one turned round",
    'let d = 2 s\nlet e = d + 1 s\nlet f = -e\nsay "${f}"\nexit\n',
    "answered",
  ],
  ["an ask's answer", 'let n = askInteger("How many?")\nsay "${n + 1}"\nexit\n', "answered"],
  ["a unit on a value", 'let n = 2\nlet d = (n) s\nsay "${d}"\nexit\n', "answered"],
  [
    "a function that returns no value",
    'function f {\n  say "x"\n}\nsay "${f()}"\nexit\n',
    "answered",
  ],
  [
    "a store into an object's own property of a dict list's name",
    'let o = {keys: [1]}\no.keys[0] = 2\nsay "${o.keys[0]}"\nexit\n',
    "answered",
  ],
  ["a sum stored back that nothing reads", 'let n = 1\nn += 0.5\nsay "done"\nexit\n', "answered"],
  // (the loop's own warning is about `xs`, and does not explain a lost `x`)
  [
    "a loop over outside data",
    'let xs = hostValue\nfor x in xs {\n  say "${x}"\n}\nexit\n',
    "answered",
  ],
  [
    "a name that another store copies into itself",
    "let n = 0.5\nwhile hostValue == 1 {\n  n = n\n}\nlet k: integer = n\nexit\n",
    "answered",
  ],
  [
    "an argument of a call in a timer's block",
    'function f(x) {\n  let k: integer = x\n}\ntimer async 1 s {\n  f("a")\n}\nwait 2 s\nexit\n',
    "answered",
  ],
  // Lost, each with the issue that ends it.
  [
    "an argument to a function that leaves by goto",
    `global n = 0\n${RETURNS}  n = k\n  goto done\n}\nf(2.5)\nlabel done\nsay "\${n}"\nexit\n`,
    lost(7018, "3: contract of f.x", "4: contract of f.x", "7: argument of f.x"),
  ],
  [
    "a store after a call that never returns",
    `function stop {\n  exit\n}\nfunction f(x) {\n  stop()\n  let k: integer = x\n}\nf(2.5)\nexit\n`,
    lost(7018, "6: contract of f.x", "8: argument of f.x"),
  ],
  // (ADR 0021 rule 1.11 counts a call as returning, so the call after it owes its error, though no run gets there)
  [
    "an argument of a call after one that never returns",
    'function stop {\n  exit\n}\nfunction g(x) {\n  let k: integer = x\n}\nstop()\ng("a")\nexit\n',
    lost(8088, "5: contract of g.x"),
  ],
  ["a sum of texts", 'let s = ["a"]\nsay "${sum(s)}"\nexit\n', lost(6431, "2: result of sum")],
];

/** The stored scripts that lose a value: script, file and line, the answer that lost it, and the issue that ends it. */
const KNOWN: readonly (readonly [script: string, at: string, by: string, issue: number])[] = [
  // A removal from a list known to be empty stops the run, and V30 §16 asks a compile error.
  ["cp9-cells/C6/removeFirst", "main.tease:2", "result of removeFirst", 7126],
  ["cp9-cells/C6/removeLast", "main.tease:2", "result of removeLast", 7126],
  ["program 6166ac885934012e", "main.tease:3", "result of removeLast", 7126],
  // A function that leaves by exit forgets what its parameters hold.
  ["program 16e5b95cc2074d8d", "hall.tease:5", "argument of leave.code", 7018],
  ["program 5453c80f8b53b3e0", "main.tease:7", "argument of inner.n", 7018],
  ["program 6e74bc58414f2eab", "main.tease:2", "argument of r.n", 7018],
  ["program 6e74bc58414f2eab", "main.tease:2", "contract of r.n", 7018],
  ["program 6e74bc58414f2eab", "main.tease:4", "argument of r.n", 7018],
];

interface Stored {
  readonly name: string;
  readonly files: readonly SourceFile[];
  readonly globals: readonly string[];
}

/** The scripts of the core's fixture. */
const fixtureScripts = (): Stored[] =>
  readFixture().map(({ name, files }) => ({ name, files, globals: ["hostValue"] }));

/** A program's key in the generator's set (`version.mjs`): its line's own, as the set grows between its lines. */
const keyOf = (line: string): string =>
  createHash("sha256").update(line).digest("hex").slice(0, 16);

/** The generator's programs: an eighth, by key, so that an added program moves none in or out; or all (`SWEEP`). */
const generatorPrograms = (): Stored[] =>
  readFileSync(
    new URL("../../../tests/fixtures/generator-version/programs.jsonl", import.meta.url),
    "utf8",
  )
    .split("\n")
    .filter((line) => line !== "")
    .flatMap((line) => {
      const key = keyOf(line);
      if (!SWEEP && !/^[01]/.test(key)) return [];
      // EVIDENCE: each line of the set is `{ files, options }` for `compileProject` (`version.mjs`'s header).
      const { files, options } = JSON.parse(line) as {
        files: SourceFile[];
        options: CompileOptions;
      };
      return [{ name: `program ${key}`, files, globals: [...(options.globals ?? [])] }];
    });

const main = (source: string): readonly SourceFile[] => [{ path: "main.tease", source }];

/** What a script lost without a word, each as its line and the answer that lost it. */
const lostIn = (source: string): string[] => [
  ...new Set(
    emptyAnswers(main(source))!.unsaid.flatMap(({ at, lostBy }) =>
      lostBy.map((by) => `${at.slice("main.tease:".length)}: ${by}`),
    ),
  ),
];

test("each witness's empty answers are explained, spoken of, or lost as its issue says", () => {
  const found = WITNESSES.map(([name, source]) => {
    const { noRun, told, unsaid } = emptyAnswers(main(source))!;
    if (unsaid.length > 0) return [name, lostIn(source).sort()];
    return [name, [...noRun.keys(), ...(told > 0 ? ["told"] : [])]];
  });
  const expected = WITNESSES.map(([name, , holds]) => {
    if (typeof holds === "object") return [name, holds.lost];
    return [name, holds === "answered" ? [] : [holds]];
  });
  assert.deepEqual(found, expected);
});

/** The core made to lose a value, one fault for each way the loss is found: `plant` gives what takes the fault out. */
const FAULTS: readonly {
  readonly name: string;
  readonly plant: () => () => void;
  readonly source: string;
  readonly lost: string;
}[] = [
  {
    name: "a load's default gives nothing: an empty answer",
    plant: () => {
      const { defaultKinds } = Values.prototype;
      Values.prototype.defaultKinds = function* () {
        return [];
      };
      return () => (Values.prototype.defaultKinds = defaultKinds);
    },
    source: 'let n = load "k", default: 1\nsay "${n}"\nexit\n',
    lost: "1: demand op",
  },
  {
    name: "a second store makes no definition: a value lost beside a known one",
    plant: () => {
      const { effectNode } = CoreProgram.prototype;
      CoreProgram.prototype.effectNode = function (this: CoreProgram, site) {
        const node = effectNode.call(this, site);
        return node?.statement?.kind === "assignmentStatement" ? null : node;
      };
      return () => (CoreProgram.prototype.effectNode = effectNode);
    },
    source: 'let n = 1\nn = 2\nsay "${n}"\nexit\n',
    lost: "2: assignment of n",
  },
  {
    name: "the check of a store reads nothing: a full answer that its check drops",
    plant: () => {
      const { storedItems } = Values.prototype;
      Values.prototype.storedItems = function* (this: Values, value, node, ...asked) {
        if (node?.kind === "parameter") return [];
        return yield* storedItems.call(this, value, node, ...asked);
      };
      return () => (Values.prototype.storedItems = storedItems);
    },
    source: "function f(x) {\n  let k: integer = x\n}\nf(1)\nexit\n",
    lost: "4: argument of f.x, as its check reads it",
  },
  {
    name: "a call in a block counts as never entered: a loss its own fault would excuse",
    plant: () => {
      const { live } = CoreProgram.prototype;
      CoreProgram.prototype.live = function (this: CoreProgram, node) {
        const inBlock = node.expression?.kind === "callExpression" && this.handlerOf(node) !== null;
        return !inBlock && live.call(this, node);
      };
      return () => (CoreProgram.prototype.live = live);
    },
    source:
      'function f(x) {\n  let k: integer = x\n}\ntimer async 1 s {\n  f("a")\n}\nwait 2 s\nexit\n',
    lost: "2: contract of f.x",
  },
];

test("a value the core is made to lose is flagged, and only while it is", () => {
  for (const { name, plant, source, lost: by } of FAULTS) {
    const unplant = plant();
    try {
      assert.ok(lostIn(source).includes(by), `${name}: ${lostIn(source).join("; ")}`);
    } finally {
      unplant();
    }
    assert.deepEqual(lostIn(source), [], name);
  }
});

for (const [set, scriptsOf] of [
  ["script of the core's fixture", fixtureScripts],
  ["program of the generator's", generatorPrograms],
] as const)
  test(`no ${set} loses a value but the known ones, and each known one still does`, () => {
    const scripts = scriptsOf();
    const found = new Set<string>();
    let asked = 0;
    for (const { name, files, globals } of scripts) {
      const answers = emptyAnswers(files, globals);
      if (answers === null) continue;
      asked += answers.asked;
      for (const { at, lostBy } of answers.unsaid)
        for (const by of lostBy) found.add(`${name} | ${at} | ${by}`);
    }
    assert.ok(asked > 1_000, `the scripts give answers to ask: ${asked}`);
    const run = new Set(scripts.map(({ name }) => name));
    const known = new Set(
      KNOWN.filter(([script]) => run.has(script)).map(
        ([script, at, by]) => `${script} | ${at} | ${by}`,
      ),
    );
    assert.deepEqual(
      {
        "a value newly lost": [...found].filter((row) => !known.has(row)).sort(),
        "a known loss that is gone: take its row out": [...known].filter((row) => !found.has(row)),
      },
      { "a value newly lost": [], "a known loss that is gone: take its row out": [] },
    );
  });
