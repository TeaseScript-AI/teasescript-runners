// The family of #3979 and #2009: an object's own field named like a built-in member or an internal step, generated over
// spelling class, receiver kind and context, in both sibling orders, with its coverage check.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { analyseCore, coreResult } from "../../../src/type-inference/core/answers.js";
import { CandidateOutsideSlice, coreOutcome } from "../../../src/type-inference/core/backend.js";
import { checkedResult } from "../../../src/type-inference/core/check-result/check-result.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import {
  analysisByLine,
  compiledByLine,
  inMode,
  MODES,
  type Mode,
} from "../../helpers/type-core-oracles.js";
import { SWEEP } from "../../helpers/sweep.js";

/** A name of each spelling class: a selection that holds a position, one that draws, a dict's list, a declared member, a length, an internal step. */
const NAMES: readonly (readonly [spelling: string, name: string])[] = [
  ["selection", "first"],
  ["drawing selection", "random"],
  ["dict list", "values"],
  ["declared member", "year"],
  ["length", "length"],
  ["internal step", "iteration"],
];

/**
 * Each receiver kind: its declaration, the receiver, and whether it owns its field: a local object literal reached by
 * whole copies that no structure holds (r4-483); any other leaves the whole request to the base dispatch (#5346).
 */
const RECEIVERS: readonly (readonly [
  kind: string,
  declare: (fields: string) => string,
  receiver: string,
  owned: boolean,
])[] = [
  ["object", (fields) => `let a = {${fields}}\n`, "a", true],
  ["copied object", (fields) => `let seed = {${fields}}\nlet a = seed\n`, "a", true],
  [
    "object tested, its test stored",
    (fields) => `let a = {${fields}}\nlet flag = a is object\nlet holder = {ok: flag}\n`,
    "a",
    true,
  ],
  [
    "optional object",
    (fields) => `let a = {${fields}}\nif hostValue is boolean {\n  a = null\n}\n`,
    "a",
    false,
  ],
  ["nested object", (fields) => `let o = {inner: {${fields}}}\n`, "o.inner", false],
  [
    "returned object",
    (fields) => `function make {\n  return {${fields}}\n}\nlet a = make()\n`,
    "a",
    false,
  ],
  ["loaded object", (fields) => `let a = load("k", default: {${fields}})\n`, "a", false],
  ["declared object", (fields) => `let a: object = {${fields}}\n`, "a", false],
  [
    "object or list",
    (fields) =>
      `let a: object | integer[] = {${fields}}\nif hostValue is boolean {\n  a = [3]\n}\n`,
    "a",
    false,
  ],
  ["outside value", () => "let a = hostValue\n", "a", false],
  [
    "cyclic object",
    (fields) =>
      `let a = {${fields}, c: {n: 1}}\na.c = a\nlet other = {last: 1.25}\nsay "\${other.last}"\n`,
    "a",
    false,
  ],
];

const SAY = 'say "${out}"\n';

/**
 * Each context: the field's value, the statements that read the receiver's field (`R.N`), and whether r4-483's guard
 * admits the result's uses (a descendant's argument or its own property step does not).
 */
const CONTEXTS: readonly (readonly [
  context: string,
  value: string,
  body: (read: string) => string,
  admitted: boolean,
])[] = [
  ["read", "hostValue", (read) => `let out: integer = ${read}\n${SAY}`, true],
  [
    "guard",
    "hostValue",
    (read) => `if ${read} is integer {\n  let out: integer = ${read}\n  ${SAY}}\n`,
    true,
  ],
  ["descendant", "{k: hostValue}", (read) => `let out: integer = ${read}.k\n${SAY}`, true],
  [
    "descendant's argument",
    "{k: hostValue}",
    (read) => `function note(v: integer) {\n  say "\${v}"\n}\nnote(${read}.k)\n`,
    false,
  ],
  [
    "descendant's property",
    "{k: {m: hostValue}}",
    (read) => `let out: integer = ${read}.k.m\n${SAY}`,
    false,
  ],
  ["store", "1", (read) => `${read} = hostValue\nlet out: integer = ${read}\n${SAY}`, true],
  [
    "invalidation",
    "hostValue",
    (read) => `if ${read} is integer {\n  ${read} = 1.5\n  let out: integer = ${read}\n  ${SAY}}\n`,
    true,
  ],
];

/**
 * The sibling orders: the field before or after a list-valued sibling, read after or before it, each compiled in its
 * mode and played with its value of `hostValue` (a fitting and a failing one between them).
 */
const ORDERS: readonly (readonly [order: string, mode: Mode, value: number | string])[] = [
  ["field first", MODES[0]!, 2],
  ["sibling first", MODES[3]!, "bad"],
];

/** The admitted contexts, in which each spelling in turn is played on the candidate route. */
const PLAYED = CONTEXTS.flatMap(([, , , admitted], index) => (admitted ? [index] : []));

/**
 * How the sibling list is read: by a loop, which leaves the field's request to the rule, or by a selection, whose
 * receiver is a property and leaves the whole request to the base dispatch (#5346).
 */
const SIBLINGS: readonly (readonly [
  sibling: string,
  read: (list: string) => string,
  covered: boolean,
])[] = [
  ["loop", (list) => `for x in ${list} {\n  say x\n}\n`, true],
  ["selection", (list) => `say "\${${list}.first}"\n`, false],
];

function source(
  declare: (fields: string) => string,
  receiver: string,
  name: string,
  at: number,
  sibling: (list: string) => string,
): string[] {
  return CONTEXTS.map(([, value, body]) => {
    const own = `${name}: ${value}`;
    const fields = at === 0 ? `${own}, xs: [3]` : `xs: [3], ${own}`;
    const reads = [body(`${receiver}.${name}`), sibling(`${receiver}.xs`)];
    return `${declare(fields)}${(at === 0 ? reads : reads.reverse()).join("")}exit\n`;
  });
}

/** The core's checked result in `mode`, the rule's or the base dispatch's (`analyseCore`'s `ownership`). */
function checked(text: string, mode: Mode, ownership: boolean): string | null {
  const request = coreRequest([{ path: "main.tease", source: text }]);
  return request === null
    ? null
    : inMode(mode, () => JSON.stringify(checkedResult(analyseCore(request, ownership), request)));
}

/** A source compiled on the candidate route and played with `hostValue` (`compiledByLine`), or its refusal. */
function played(text: string, mode: Mode, value: number | string): string {
  const files = [{ path: "main.tease", source: text }];
  try {
    return JSON.stringify(
      compiledByLine(files, mode, ["hostValue"], "refused", { hostValue: value }),
    );
  } catch (error) {
    return refusal(error);
  }
}

/** The same source's base dispatch alone on the candidate route (`coreOutcome`'s `base`): its refusal, or `null`. */
function baseRefusal(text: string, mode: Mode): string | null {
  try {
    inMode(mode, () =>
      compileProjectWithBackend(
        [{ path: "main.tease", source: text }],
        { globals: ["hostValue"] },
        { name: "core", analyze: (request) => coreOutcome(request, "refused", true) },
      ),
    );
    return null;
  } catch (error) {
    return refusal(error);
  }
}

/** A refusal of the candidate route by its reason and site; any other error is thrown. */
function refusal(error: unknown): string {
  if (error instanceof CandidateOutsideSlice)
    return `refused: ${error.what} at ${error.site.file}:${error.site.start}:${error.site.end}`;
  throw error;
}

/**
 * V30 §§12, 13, ADR 0021 rules 1.3, 1.4, 5.4 (r4-483): a local object literal's field of any name owes what a plain
 * name of its length owes, at the core and, unless the base dispatch refuses it, played (each spelling in one context, by
 * turns); another receiver or an unadmitted use keeps the base dispatch for the request (#5346). Each combination, but
 * 23 costly ones only under `SWEEP`.
 */
test("an object's own field named like a member or an internal step owes what a plain name owes, and another receiver keeps the base dispatch (#3979, #2009)", (t) => {
  const wrong: string[] = [];
  const covered = new Set<string>();
  const left = new Set<string>();
  let screened = 0;
  let plays = 0;
  NAMES.forEach(([spelling, name], turn) => {
    const plain = "z".repeat(name.length);
    for (const [kind, declare, receiver, literal] of RECEIVERS)
      for (const [sibling, read, local] of SIBLINGS)
        ORDERS.forEach(([order, mode, value], at) => {
          const named = source(declare, receiver, name, at, read);
          const twins = source(declare, receiver, plain, at, read);
          named.forEach((text, index) => {
            const where = `${spelling} | ${kind} | ${CONTEXTS[index]![0]} | ${order} | ${sibling}`;
            // (an object that holds itself, invalidated, takes some 20 s a cell, a thousand times any other, #7071: one
            // of its 24 cells, which cost alike, and all of them under `SWEEP`)
            const costly = kind === "cyclic object" && CONTEXTS[index]![0] === "invalidation";
            if (costly && !SWEEP && (turn !== 0 || at !== 0 || sibling !== "loop")) {
              left.add(where);
              return;
            }
            if (literal && local && CONTEXTS[index]![3]) {
              const files = (each: string) => [{ path: "main.tease", source: each }];
              const core = analysisByLine(files(text), mode);
              if (core !== analysisByLine(files(twins[index]!), mode)?.replaceAll(plain, name))
                wrong.push(`${where}: not the twin's analysis\n${text}`);
              else if (core !== null) covered.add(where);
              if (index !== PLAYED[turn % PLAYED.length]) return;
              const got = played(text, mode, value);
              // (a refusal is the same source's base dispatch's, its screen standing first: same reason and site)
              if (got.startsWith("refused: ")) {
                if (got === baseRefusal(text, mode)) screened += 1;
                else wrong.push(`${where}: not the base dispatch's refusal\n${text}  got:  ${got}`);
                return;
              }
              // (where it plays, its twin plays alike: a refusal of the twin's is a difference)
              const twin = played(twins[index]!, mode, value).replaceAll(plain, name);
              if (got === twin) plays += 1;
              else wrong.push(`${where}\n${text}  got:  ${got}\n  twin: ${twin}`);
              return;
            }
            const got = checked(text, mode, true);
            if (got === null) return;
            // (an internal step's name is a property already, its receiver owning none: its twin's request, which an
            // independent sibling, `other.last`, may own)
            const owes =
              spelling === "internal step"
                ? checked(twins[index]!, mode, true)?.replaceAll(plain, name)
                : checked(text, mode, false);
            if (got !== owes) wrong.push(`${where}: not what it owes\n${text}`);
            else covered.add(where);
          });
        });
  });
  t.diagnostic(`${plays} played as their twins, ${screened} refused by the base dispatch's screen`);
  assert.deepEqual(wrong, []);
  const missing = NAMES.flatMap(([spelling]) =>
    RECEIVERS.flatMap(([kind]) =>
      CONTEXTS.flatMap(([context]) =>
        ORDERS.flatMap(([order]) =>
          SIBLINGS.map(([sibling]) => `${spelling} | ${kind} | ${context} | ${order} | ${sibling}`),
        ).filter((where) => !covered.has(where) && !left.has(where)),
      ),
    ),
  );
  assert.deepEqual(missing, []);
  assert.equal(left.size, SWEEP ? 0 : 23);
});

/**
 * r4-483, clause 3 of #3979's design round 2: the guard is counted apart, so a request whose ownable reads all have list
 * receivers is the base dispatch's analysis: at exactly its allowance, its result and its charged total.
 */
test("a request the guard finds no table for is the base dispatch's analysis at its allowance (#3979)", () => {
  const request = coreRequest([
    { path: "main.tease", source: "let xs = [0]\nsay xs.first + 1\nexit\n" },
  ])!;
  const base = analyseCore(request, false);
  const limited = {
    ...request,
    options: { ...request.options, typeAnalysisWorkLimit: base.budget.total },
  };
  const answers = analyseCore(limited);
  assert.deepEqual(coreResult(answers), coreResult(base));
  assert.equal(answers.budget.total, base.budget.total);
  assert.ok(answers.work.finishing > base.work.finishing);
});

/**
 * r4-483's guard on the candidate route, in four modes: an owned field's descendant used as a count plays as its
 * plain-name twin; passed as an argument it keeps the base dispatch, a warning whose check stops the run.
 */
test("an owned field's descendant plays as its twin where the guard admits its use, and as the base dispatch where it does not (#3979)", () => {
  const counted = (name: string) =>
    `let a = {${name}: {k: hostValue}}\nrepeat a.${name}.k {\n  say "yes"\n}\nexit\n`;
  const passed =
    'function note(v: integer) {\n  say "${v}"\n}\nlet a = {first: {k: 1.5}}\nnote(a.first.k)\nexit\n';
  for (const mode of MODES) {
    const twin = played(counted("zzzzz"), mode, 2).replaceAll("zzzzz", "first");
    assert.ok(twin.includes('"say yes","say yes"'), JSON.stringify([mode, twin]));
    assert.equal(played(counted("first"), mode, 2), twin, JSON.stringify(mode));
    const got = compiledByLine(
      [{ path: "main.tease", source: passed }],
      mode,
      ["hostValue"],
      "refused",
      { hostValue: 0 },
    );
    assert.ok((got.run ?? []).includes("TSR058 at line 5"), JSON.stringify([mode, got]));
  }
});

/**
 * r4-483, clause 3: under a table the compile's later known values (a lifted region's presentation, read after the
 * route) are answered inside the decision, so the sealed ledger is never charged after it; in four modes.
 */
test("a request under a table answers the compile's later known values inside the decision, through regional lift (#3979)", () => {
  const locals = Array.from(
    { length: 4 },
    (_, i) => `  let n${i}: integer = ${i}\n  say n${i}\n`,
  ).join("");
  const source = `function pair(a, b) {\n  let local = a\n  say local\n  return a + b\n}\nfunction show(p) {\n  let o = [5]\n  say o.length\n${locals}  let k = p + p\n  say k\n  say pair(p, 2)\n}\nlet z = {length: 9}\nsay z.length\nshow(3)\nsay pair("x", "y")\nexit\n`;
  for (const mode of MODES) {
    const got = compiledByLine([{ path: "main.tease", source }], mode, ["hostValue"], "refused", {
      hostValue: 0,
    });
    assert.ok((got.run ?? []).includes("say 9"), JSON.stringify([mode, got]));
  }
});
