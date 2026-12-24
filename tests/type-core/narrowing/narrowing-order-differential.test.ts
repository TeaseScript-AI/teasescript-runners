import assert from "node:assert/strict";
import baseTest from "node:test";
import { isDeepStrictEqual } from "node:util";

import { compileAndPlayVariants, type FlowRun } from "../../helpers/flow-differential.js";
import { skipping } from "../../helpers/core-refusals.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";

const test = skipping(baseTest, import.meta.url);

/* Narrowing against the runtime's evaluation order (V30 §13), each construct with one kind of change: its call that
 * clears `x` and read of `x`, in both orders, is reported (an error, or a warning whose check fails) exactly when the
 * run fails there. Its twin reads `x` through a global `object`'s property, compiles, and fails where the read would.
 */

/** A part of a construct: with the call that clears `x`, or with the read of `x`; `null` where the part cannot hold it. */
interface Part {
  readonly clear: string | null;
  readonly read: string | null;
}

interface Construct {
  readonly name: string;
  readonly parts: readonly [Part, Part];
  /** The construct's line, with its parts in written order. */
  readonly line: (parts: readonly [string, string]) => string;
  /** The parts are always written in the order given. */
  readonly fixed?: boolean;
  /** The run answers a number ask with 1, so the assignment around the ask completes. */
  readonly answers?: boolean;
  /**
   * The command forgets what is known about `x` before its parts run, since it first waits for the previous message's
   * pacing, where a block may run (V30 §13). A read written first is reported too, so only a failing run is checked.
   */
  readonly forgetsFirst?: boolean;
}

const named = (name: string, part: Part): Part => ({
  clear: part.clear === null ? null : `${name}: ${part.clear}`,
  read: part.read === null ? null : `${name}: ${part.read}`,
});

const TEXT: Part = { clear: '"${clearText()}"', read: '"${x + 1}"' };
const SECONDS: Part = { clear: "clearInteger() s", read: "x s" };
const INTEGER: Part = { clear: "clearInteger()", read: "x + 1" };
const DISPLAY: Part = { clear: "clearDisplay()", read: '["visible"][x - 5]' };
/** `false` both ways, so that a lock call writes no time lock, which would need the session's clock. */
const BOOLEAN: Part = { clear: "clearInteger() > 5", read: "x > 9" };

const CONSTRUCTS: readonly Construct[] = [
  {
    name: "a named timer's label and duration",
    parts: [named("label", TEXT), named("duration", SECONDS)],
    line: ([a, b]) => `timer(${a}, ${b})`,
  },
  {
    name: "a named async timer's display and duration",
    parts: [named("display", DISPLAY), named("duration", SECONDS)],
    line: ([a, b]) => `let t = timer(${a}, ${b}, async: true) { say "t" }`,
  },
  {
    name: "a named timer's display and label",
    parts: [named("display", DISPLAY), named("label", TEXT)],
    line: ([a, b]) => `timer(${a}, ${b}, duration: 1 s)`,
  },
  {
    name: "a short timer's duration and label",
    parts: [SECONDS, TEXT],
    line: ([a, b]) => `timer async ${a} ${b}`,
    fixed: true,
  },
  {
    name: "a play command's options",
    parts: [named("startAt", SECONDS), named("volume", { clear: "clearVolume()", read: "x / 10" })],
    line: ([a, b]) => `playAudio(file: "a.mp3", ${a}, ${b})`,
    forgetsFirst: true,
  },
  {
    name: "an ask's question and hint",
    parts: [TEXT, named("hint", TEXT)],
    line: ([a, b]) => `let a = askText ${a}, ${b}`,
    fixed: true,
  },
  {
    name: "askPassword's question and hint",
    parts: [TEXT, named("hint", TEXT)],
    line: ([a, b]) => `let a = askPassword ${a}, ${b}`,
    fixed: true,
  },
  {
    name: "an ask's hint and prefill",
    parts: [named("hint", TEXT), named("prefill", TEXT)],
    line: ([a, b]) => `let a = askText "Q", ${a}, ${b}`,
  },
  {
    name: "askBoolean's named arguments",
    parts: [named("yesText", TEXT), named("noText", TEXT)],
    line: ([a, b]) => `let a = askBoolean "Q", ${a}, ${b}`,
  },
  {
    name: "askBooleans' named arguments",
    parts: [
      named("texts", { clear: '[clearText(), "B"]', read: '["${x + 1}", "B"]' }),
      named("prefill", { clear: "[clearInteger() > 0, true]", read: "[x > 0, true]" }),
    ],
    line: ([a, b]) => `let a = askBooleans "Q", ${a}, ${b}`,
  },
  {
    name: "askChoice's options",
    parts: [TEXT, TEXT],
    line: ([a, b]) => `let a = askChoice ${a}, ${b}`,
  },
  {
    name: "askChoice's options and prefill",
    parts: [TEXT, named("prefill", TEXT)],
    line: ([a, b]) => `let a = askChoice "a", ${a}, ${b}`,
    fixed: true,
  },
  {
    name: "showButton's label and options",
    parts: [TEXT, named("timeout", SECONDS)],
    line: ([a, b]) => `showButton ${a}, ${b}`,
    fixed: true,
  },
  {
    name: "showButton's options",
    parts: [
      named("background", { clear: "clearColour()", read: '["#336699"][x - 5]' }),
      named("timeout", SECONDS),
    ],
    line: ([a, b]) => `showButton "Go", ${a}, ${b}`,
  },
  {
    // The list has no position 1 or 6, so the default runs, after the index.
    name: "a get's index and default",
    parts: [INTEGER, TEXT],
    line: ([a, b]) => `let r = ["a"].get(${a}, default: ${b})`,
    fixed: true,
  },
  {
    // The text is no JSON, so the default runs, after `files:`, which is written after it.
    name: "fromJson's files and default",
    parts: [{ clear: "clearInteger() > 0", read: "x + 1 > 0" }, TEXT],
    line: ([a, b]) => `let r = fromJson("{", default: ${b}, files: ${a})`,
    fixed: true,
  },
  {
    // No time lock, so the run stops where the Playroom locks.
    name: "encryptText's password and timeLock",
    parts: [named("password", TEXT), named("timeLock", BOOLEAN)],
    line: ([a, b]) => `let r = encryptText("t", ${a}, ${b}, publicKey: false)`,
  },
  {
    // The question of a password field is said where `password:` stands; the field then waits for the player.
    name: "a lock call's password field and timeLock",
    parts: [
      named("password", {
        clear: 'askPassword("${clearText()}")',
        read: 'askPassword("${x + 1}")',
      }),
      named("timeLock", BOOLEAN),
    ],
    line: ([a, b]) => `let r = encryptText("t", ${a}, ${b}, publicKey: false)`,
  },
  {
    name: "encryptText's publicKey and timeLock",
    parts: [named("publicKey", BOOLEAN), named("timeLock", BOOLEAN)],
    line: ([a, b]) => `let r = encryptText("t", password: "p", ${a}, ${b})`,
  },
  {
    // The text is no lock, so the default runs, after `key:`, which is written after it.
    name: "decryptText's key and default",
    parts: [TEXT, TEXT],
    line: ([a, b]) => `let r = decryptText("x", default: ${b}, key: ${a})`,
    fixed: true,
  },
  {
    // The text is no lock, so the default runs, after `password:`, which is written after it.
    name: "decryptText's password and default",
    parts: [TEXT, TEXT],
    line: ([a, b]) => `let r = decryptText("x", default: ${b}, password: ${a})`,
    fixed: true,
  },
  {
    name: "named call arguments",
    parts: [named("a", INTEGER), named("b", INTEGER)],
    line: ([a, b]) => `let r = add(${a}, ${b})`,
  },
  ...(["+=", "-="] as const).map((operator): Construct => ({
    name: `'${operator}' with a call`,
    parts: [
      { clear: null, read: "x" },
      { clear: "clearInteger()", read: null },
    ],
    line: ([a, b]) => `${a} ${operator} ${b}`,
    fixed: true,
  })),
  {
    name: "'+=' with an ask",
    parts: [
      { clear: null, read: "x" },
      { clear: "askInteger clearText()", read: null },
    ],
    line: ([a, b]) => `${a} += ${b}`,
    fixed: true,
    answers: true,
  },
  {
    name: "the operands of '+=' with a call",
    parts: [
      { clear: "clearInteger()", read: "x" },
      { clear: "clearInteger()", read: "x" },
    ],
    line: ([a, b]) => `x += ${a} + ${b}`,
  },
  {
    name: "the operands of '+=' with an ask",
    parts: [
      { clear: "(askInteger clearText())", read: "x" },
      { clear: "(askInteger clearText())", read: "x" },
    ],
    line: ([a, b]) => `x += ${a} + ${b}`,
    answers: true,
  },
];

/** The functions that clear `x` and give a value of each kind the parts need. */
const CLEARS: Readonly<Record<string, string>> = {
  clearText: '"b"',
  clearInteger: "1",
  clearDisplay: '"visible"',
  clearColour: '"#336699"',
  clearVolume: "0.5",
};

/**
 * `main.tease` with the construct's line where `x` is narrowed, or, for the twin, with `x` held in a property of an
 * `object`; and the 1-based line of the construct.
 */
function program(line: string, twin: boolean): { readonly source: string; readonly at: number } {
  const place = twin ? "o.n" : "x";
  const lines = [
    twin ? "global o: object = { n: 5 }" : 'global x: integer? = load("x", default: 5)',
    ...Object.entries(CLEARS).flatMap(([name, value]) => [
      `function ${name} {`,
      `    ${place} = null`,
      `    return ${value}`,
      "}",
    ]),
    "function add(a: integer, b: integer) {",
    "    return a + b",
    "}",
    `if ${place} != null {`,
    `    ${twin ? line.replaceAll(/\bx\b/g, place) : line}`,
    "}",
    'say "after"',
    "exit",
  ];
  return { source: lines.join("\n"), at: lines.length - 3 };
}

/** Each variant of a construct: its line, and whether the call is written before the read. */
function variants(construct: Construct): { readonly line: string; readonly clearFirst: boolean }[] {
  const found = new Map<string, boolean>();
  for (const clearAt of [0, 1] as const) {
    const clear = construct.parts[clearAt].clear;
    const read = construct.parts[1 - clearAt]!.read;
    if (clear === null || read === null) continue;
    const parts: [string, string] = clearAt === 0 ? [clear, read] : [read, clear];
    found.set(construct.line(parts), clearAt === 0);
    if (construct.fixed !== true) found.set(construct.line([parts[1], parts[0]]), clearAt === 1);
  }
  return [...found].map(([line, clearFirst]) => ({ line, clearFirst }));
}

test("narrowing agrees with the runtime on the order of each construct's parts", () => {
  for (const construct of CONSTRUCTS)
    for (const { line, clearFirst } of variants(construct)) {
      const label = `${construct.name}: ${line}`;
      const failedAt =
        (at: number) =>
        (run: FlowRun): boolean =>
          run.failure !== null && run.failure.path === "main.tease" && run.failure.line === at;
      const outcome = (twin: boolean) => {
        const { source, at } = program(line, twin);
        const compiled = compileAndPlayVariants(
          [{ path: "main.tease", source }],
          [],
          {},
          construct.answers === true ? "1" : null,
        );
        for (const run of compiled.runs)
          if (run.failure !== null && !failedAt(at)(run))
            assert.fail(`${label}: failed with ${run.failure.code} at line ${run.failure.line}`);
        return {
          at,
          errors: compiled.diagnostics
            .filter((diagnostic) => diagnostic.severity === "error")
            .map((diagnostic) => [diagnostic.code, diagnostic.span.start.line + 1]),
          warned: compiled.diagnostics.some(
            (diagnostic) =>
              diagnostic.severity === "warning" && diagnostic.span.start.line + 1 === at,
          ),
          runs: compiled.runs,
          fails: compiled.runs.some(failedAt(at)),
        };
      };
      const checked = outcome(false);
      const twin = outcome(true);
      assert.deepEqual(twin.errors, [], `${label}: the twin compiles`);
      assert.equal(twin.runs.length, 1, label);
      // The parts run in source order: the read fails exactly when the call that clears `x` comes first.
      assert.equal(twin.fails, clearFirst, `${label}: the twin's run`);
      const erred = checked.errors.length > 0;
      assert.deepEqual(
        checked.errors,
        erred ? [["TSV043", checked.at]] : [],
        `${label}: only the read is reported`,
      );
      // (V30 §13, Type tests and narrowing, r4-444: a check a call in between may undo is a warning at the use, checked
      // there when the script runs, where the compiler does not prove the use wrong)
      const reported = erred || (checked.warned && checked.fails);
      if (construct.forgetsFirst === true) assert.ok(reported || !twin.fails, label);
      else assert.equal(reported, twin.fails, `${label}: reported exactly when the run fails`);
      if (!erred)
        assert.equal(checked.fails, twin.fails, `${label}: no error, but runs unlike its twin`);
    }
});

/* The order inside one line (V30 §5) where the line changes a list or dict beside a tested read of it, or holds the
 * change inside the path it uses. Each row's answer is written from V30; for a `wrong` read, the same line with `note`,
 * which says what it was handed, confirms what the run reads there.
 */

/**
 * What V30 asks of a line. `clean`: the test still holds, so no error or warning. `right`: a change dropped the test and
 * left a fitting value, so no error. `wrong`: the value no longer fits or is gone, so an error, or a warning and a stop
 * at the line. `error`: no run gets past the line, whatever a later part changes, so an error and not a warning.
 */
type Answer = "clean" | "right" | "wrong" | "error";

interface Row {
  readonly name: string;
  readonly files: readonly { readonly path: string; readonly source: string }[];
  /** The line under the test, 1-based, in `main.tease`. */
  readonly at: number;
  readonly answer: Answer;
  /** What the line says: all of it where it is not `wrong`. */
  readonly says: readonly string[];
  /** The value the host gives as `hostValue`. */
  readonly host?: SerializableRuntimeValue;
  /** The line with `note` in place of `whole`, and what it is handed, where `whole` would stop a `wrong` read. */
  readonly reference?: { readonly source: string; readonly handed: string };
}

/** The rows that go wrong today, each by the step of #8091, or the issue, that mends it. */
const HELD: readonly (readonly [rows: RegExp, mendedBy: string])[] = [
  // a change in place counts at the end of its statement, not at its call
  [
    /\| xs\[0\] .*\| (removeFirst|removeAt|remove|reverse|sort), then the read \| arguments$/,
    "#8091 step 2",
  ],
  [/^loaded \| d\["a"\] .*\| remove, then the read \| arguments$/, "#8091 step 2"],
  // (refused today: the `clear` counts for the read before it)
  [/^loaded \| .*\| the read, then clear \| and$/, "#8091 step 2"],
  // the old value of a `+=` is not asked of the test on its place
  [/\| an element \| .*\| \+=$/, "#8091 step 6"],
  // no test counts for what a store or a method goes into
  [/^(loaded \| m|(known|loaded) \| rows\[0\]) \| unchanged \| (add|\+?=.*)$/, "#8091 step 7"],
  // a list proved empty, or a key proved gone, is read as if it held something
  [/\| clear, then the read \| arguments$/, "#3748"],
  [/^known \| d\["a"\] .*\| remove, then the read \| arguments$/, "#3748"],
  // no date of a default's read is right yet
  [/\| the default of a load \| replaced \| a key$/, "#8087 step 1d"],
];

const DATA: Readonly<Record<string, (declared: string, value: string) => string>> = {
  known: (declared, value) => `let ${declared} = ${value}`,
  // (a literal's exact value would answer without the test)
  loaded: (declared, value) => `let ${declared} = load("stored", default: ${value})`,
};

/** The functions a line may call besides `act`. */
const HELPERS: Readonly<Record<string, string>> = {
  one: "function one(a) {\n  return 1\n}",
  two: "function two(a, b) {\n  return 1\n}",
  whole: 'function whole(n: integer) {\n  say "got ${n}"\n  return 1\n}',
  note: 'function note(n) {\n  say "got ${n}"\n  return 1\n}',
  word: 'function word(n: string) {\n  say "got ${n}"\n  return 1\n}',
};

const TIMER = (body: string): string => `timer async hidden 1 s { ${body} }\n  wait 2 s`;

function row(
  name: string,
  parts: {
    readonly declaration: string;
    /** The test around the line; none where the line holds its own. */
    readonly test?: string;
    /** The line, with the lines of its block after it. */
    readonly line: string;
    /** The body of `act`, which the line may call. */
    readonly act?: string;
    /** `act` stands in a second file. */
    readonly apart?: boolean;
    readonly answer: Answer;
    readonly says?: readonly string[];
    readonly handed?: string | undefined;
    readonly host?: SerializableRuntimeValue;
  },
): Row {
  const act = `function act {\n  ${parts.act ?? "return 1"}\n}`;
  const main = (line: string): string =>
    [
      parts.declaration,
      `if ${parts.test ?? "true"} {`,
      `  ${line}`,
      "}",
      'say "after"',
      "exit",
      ...(parts.apart === true || !line.includes("act(") ? [] : [act]),
      ...Object.entries(HELPERS).flatMap(([helper, code]) =>
        line.includes(`${helper}(`) ? [code] : [],
      ),
      "",
    ].join("\n");
  return {
    name,
    files: [
      { path: "main.tease", source: main(parts.line) },
      ...(parts.apart === true ? [{ path: "part.tease", source: `global ${act}\nexit\n` }] : []),
    ],
    at: parts.declaration.split("\n").length + 2,
    answer: parts.answer,
    says: parts.says ?? [],
    ...(parts.host === undefined ? {} : { host: parts.host }),
    ...(parts.handed === undefined
      ? {}
      : {
          reference: { source: main(parts.line.replace("whole(", "note(")), handed: parts.handed },
        }),
  };
}

/** A tested read, and a value its test rules out. */
interface Read {
  readonly path: string;
  readonly declared: string;
  readonly value: string;
  readonly test: string;
  readonly bad: string;
  readonly changes: Readonly<Record<string, Change>>;
}

/** What a change does, in the line or in the function it calls, and what the path gives after it. */
interface Change {
  readonly inLine?: string;
  readonly inFunction?: string;
  readonly leaves: "bad" | "good" | "nothing" | "unchanged";
}

const listChanges = (bad: string): Readonly<Record<string, Change>> => ({
  removeFirst: { inLine: "xs.removeFirst()", inFunction: "xs.removeFirst()", leaves: "bad" },
  removeAt: { inLine: "xs.removeAt(0)", inFunction: "xs.removeAt(0)", leaves: "bad" },
  remove: { inLine: "xs.remove(5)", inFunction: "xs.remove(5)", leaves: "bad" },
  reverse: { inLine: "xs.reverse()", inFunction: "xs.reverse()", leaves: "bad" },
  clear: { inLine: "xs.clear()", inFunction: "xs.clear()", leaves: "nothing" },
  add: { inLine: "xs.add(7)", inFunction: "xs.add(7)", leaves: "good" },
  "an element replaced": { inFunction: `xs[0] = ${bad}`, leaves: "bad" },
  "the list replaced": { inFunction: `xs = [${bad}]`, leaves: "bad" },
  "a timer": { inFunction: TIMER(`xs[0] = ${bad}`), leaves: "bad" },
  "no change": { inFunction: 'say "act"', leaves: "unchanged" },
});

const dictChanges = (bad: string): Readonly<Record<string, Change>> => ({
  remove: { inLine: 'd.remove("a")', inFunction: 'd.remove("a")', leaves: "nothing" },
  clear: { inLine: "d.clear()", inFunction: "d.clear()", leaves: "nothing" },
  "an entry replaced": { inFunction: `d["a"] = ${bad}`, leaves: "bad" },
  "a timer": { inFunction: TIMER(`d["a"] = ${bad}`), leaves: "bad" },
  "no change": { inFunction: 'say "act"', leaves: "unchanged" },
});

const READS: Readonly<Record<string, Read>> = {
  "xs[0] not null": {
    path: "xs[0]",
    declared: "xs: integer?[]",
    value: "[5, null]",
    test: "xs[0] != null",
    bad: "null",
    changes: listChanges("null"),
  },
  "xs[0] is integer": {
    path: "xs[0]",
    declared: "xs: (integer | string)[]",
    value: '[5, "b"]',
    test: "xs[0] is integer",
    bad: "b",
    changes: listChanges('"b"'),
  },
  // (`sort` takes no list with a null or of two kinds, V30 §16)
  "xs[0] is integer, of numbers": {
    path: "xs[0]",
    declared: "xs: number[]",
    value: "[5, 2.5]",
    test: "xs[0] is integer",
    bad: "2.5",
    changes: { sort: { inLine: "xs.sort()", inFunction: "xs.sort()", leaves: "bad" } },
  },
  'd["a"] not null': {
    path: 'd["a"]',
    declared: "d: (integer?) dict",
    value: "dict{a: 5}",
    test: 'd["a"] != null',
    bad: "null",
    changes: dictChanges("null"),
  },
  'd["a"] is integer': {
    path: 'd["a"]',
    declared: "d: (integer | string) dict",
    value: "dict{a: 5}",
    test: 'd["a"] is integer',
    bad: "b",
    changes: dictChanges('"b"'),
  },
};

const LINES: Readonly<Record<string, (first: string, second: string) => string>> = {
  arguments: (first, second) => `let r = two(${first}, ${second})`,
  // (its right side runs on a way of its own, where a change on the left has been counted)
  and: (first, second) => `let r = ${first} > 0 and ${second} > 0`,
};

const BESIDE: readonly Row[] = Object.entries(DATA).flatMap(([data, declare]) =>
  Object.entries(READS).flatMap(([read, { path, declared, value, test, bad, changes }]) =>
    Object.entries(changes).flatMap(([change, { inLine, inFunction, leaves }]) =>
      [
        ...(inLine === undefined ? [] : [[change, `one(${inLine})`, ""] as const]),
        ...(inFunction === undefined
          ? []
          : [[`${change} in a function`, "act()", `${inFunction}\n  return 1`] as const]),
      ].flatMap(([name, call, act]) =>
        Object.entries(LINES).flatMap(([kind, line]) => {
          if (kind === "and" && read !== "xs[0] not null") return [];
          const parts = { declaration: declare(declared, value), test, act };
          const acts = leaves === "unchanged" ? ["act"] : [];
          const handed = {
            bad: `got ${bad}`,
            nothing: "stop",
            good: undefined,
            unchanged: undefined,
          };
          const after = {
            bad: "wrong",
            nothing: "wrong",
            good: "right",
            unchanged: "clean",
          } as const;
          return [
            row(`${data} | ${read} | ${name}, then the read | ${kind}`, {
              ...parts,
              line: line(call, `whole(${path})`),
              answer: after[leaves],
              says: [...acts, "got 5"],
              ...(kind === "arguments" ? { handed: handed[leaves] } : {}),
            }),
            row(`${data} | ${read} | the read, then ${name} | ${kind}`, {
              ...parts,
              line: line(`whole(${path})`, call),
              answer: "clean",
              says: ["got 5", ...acts],
            }),
          ];
        }),
      ),
    ),
  ),
);

/** A line that uses the path `P`, `[5, 6]`, with a call inside it: what the call gives, and what a right line says. */
const USES: Readonly<Record<string, readonly [line: string, gives: string, says?: string]>> = {
  "a key": ["let r = whole(P[act()])", "0", "got 5"],
  "a key, and": ["let r = P != null and whole(P[act()]) > 0", "0", "got 5"],
  contains: ['say "${P.contains(act())}"', "1", "false"],
  "contains, and": ["let r = P != null and P.contains(act())", "1"],
  get: ['say "${P.get(act(), default: 3)}"', "0", "5"],
  add: ["P.add(act())", "1"],
  "=": ["P[0] = act()", "1"],
  // (the sum is the store's last part, after the call that may set a timer)
  "= of a sum": ["P[0] = 1 + act()", "1"],
  "= at a key": ["P[act()] = 1", "0"],
  "+=": ["P[0] += act()", "1"],
  "+= at a key": ["P[act()] += 1", "0"],
};

/** A path to a list that may be null, and what a function does to it before the line uses it. */
const PATHS: readonly {
  readonly path: string;
  readonly declared: string;
  readonly value: string;
  readonly changes: Readonly<Record<string, readonly [act: string, answer: Answer]>>;
}[] = [
  {
    path: "m",
    declared: "m: integer[]?",
    value: "[5, 6]",
    changes: {
      replaced: ["m = null", "wrong"],
      "replaced by a timer": [TIMER("m = null"), "wrong"],
      unchanged: ['say "act"', "clean"],
    },
  },
  {
    path: "rows[0]",
    declared: "rows: (integer[]?)[]",
    value: "[[5, 6], null]",
    changes: {
      removeFirst: ["rows.removeFirst()", "wrong"],
      reverse: ["rows.reverse()", "wrong"],
      clear: ["rows.clear()", "wrong"],
      add: ["rows.add(null)", "right"],
      replaced: ["rows[0] = null", "wrong"],
      unchanged: ['say "act"', "clean"],
    },
  },
];

const INSIDE: readonly Row[] = Object.entries(DATA).flatMap(([data, declare]) =>
  PATHS.flatMap(({ path, declared, value, changes }) =>
    Object.entries(changes).flatMap(([change, [act, answer]]) =>
      Object.entries(USES).map(([use, [line, gives, says]]) =>
        row(`${data} | ${path} | ${change} | ${use}`, {
          declaration: declare(declared, value),
          ...(use.endsWith(", and") ? {} : { test: `${path} != null` }),
          line: line.replaceAll("P", path),
          act: `${act}\n  return ${gives}`,
          answer,
          says: [...(change === "unchanged" ? ["act"] : []), ...(says === undefined ? [] : [says])],
        }),
      ),
    ),
  ),
);

/** An element that its own key, or the right side beside it, changes. */
const ELEMENTS: readonly Row[] = Object.entries(DATA).flatMap(([data, declare]) =>
  Object.entries({
    "a removal": "xs.removeFirst()",
    replaced: "xs[0] = null",
    "replaced by a timer": TIMER("xs[0] = null"),
    unchanged: 'say "act"',
  }).flatMap(([change, act]) => {
    const parts = { declaration: declare("xs: integer?[]", "[5, null]"), test: "xs[0] != null" };
    const acts = change === "unchanged" ? ["act"] : [];
    // (a key that a call gives need not be known to select what the test named, V30 §13)
    const answer: Answer = change === "unchanged" ? "right" : "wrong";
    return [
      row(`${data} | an element | ${change} | a key`, {
        ...parts,
        line: "let r = whole(xs[act()])",
        act: `${act}\n  return 0`,
        answer,
        says: [...acts, "got 5"],
        ...(change === "unchanged" ? {} : { handed: "got null" }),
      }),
      row(`${data} | an element | ${change} | += at a key`, {
        ...parts,
        line: "xs[act()] += 1",
        act: `${act}\n  return 0`,
        answer,
        says: acts,
      }),
      // (V30 §5: the old value is read before the right side runs)
      row(`${data} | an element | ${change} | +=`, {
        ...parts,
        line: "xs[0] += act()",
        act: `${act}\n  return 1`,
        answer: "clean",
        says: acts,
      }),
    ];
  }),
);

/** A default that calls a function before it reads (V30 §18: it is evaluated where it is chosen). */
const DEFAULTS: readonly Row[] = Object.entries(DATA).flatMap(([data, declare]) =>
  Object.entries({
    load: (value: string) => `load("none", default: ${value})`,
    get: (value: string) => `[9].get(3, default: ${value})`,
  }).flatMap(([source, choose]) =>
    Object.entries({ replaced: "xs[0] = null", unchanged: 'say "act"' }).flatMap(([change, act]) =>
      Object.entries({
        "a sum": ["integer", "act() + xs[0]"],
        "a list": ["integer[]", "[act(), xs[0]]"],
        "a key": ["integer", "xs[act()]"],
      }).flatMap(([form, [type, value]]) =>
        source === "get" && form === "a list"
          ? []
          : [
              row(`${data} | the default of a ${source} | ${change} | ${form}`, {
                declaration: declare("xs: integer?[]", "[5, null]"),
                test: "xs[0] != null",
                line: `let r: ${type} = ${choose(value!)}`,
                act: `${act}\n  return 0`,
                answer: change === "replaced" ? "wrong" : "right",
                says: change === "replaced" ? [] : ["act"],
              }),
            ],
      ),
    ),
  ),
);

const REMOVAL = "one(XS.removeFirst())";
const REPLACE = "XS[0] = null\n  return 0";
/** The two faults of order, a change in the line and one in a path's key, where a list or a line of another kind holds. */
const PLACES: readonly Row[] = [
  {
    place: "a speaker's list",
    declaration: "global speaker coach { scores: [5, null] }",
    list: "coach.scores",
    line: (call: string) => `let r = ${call}`,
  },
  {
    place: "a for",
    declaration: "let xs: integer?[] = [5, null]",
    list: "xs",
    line: (call: string) => `for n in [${call}] {\n    one(n)\n  }`,
  },
  {
    place: "a switch",
    declaration: "let xs: integer?[] = [5, null]",
    list: "xs",
    line: (call: string) => `switch ${call} {\n    default { one(1) }\n  }`,
  },
  {
    place: "a function in another file",
    declaration: "global xs: integer?[] = [5, null]",
    list: "xs",
    line: (call: string) => `let r = ${call}`,
    apart: true,
  },
].flatMap(({ place, declaration, list, line, apart = false }) => {
  const parts = { declaration, test: `${list}[0] != null`, apart };
  const beside = `two(${apart ? "act()" : REMOVAL.replace("XS", list)}, whole(${list}[0]))`;
  return [
    row(`${place} | a removal, then the read`, {
      ...parts,
      line: line(beside),
      act: `${list}.removeFirst()\n  return 1`,
      answer: "wrong",
      handed: "got null",
    }),
    row(`${place} | replaced | a key`, {
      ...parts,
      line: line(`whole(${list}[act()])`),
      act: REPLACE.replace("XS", list),
      answer: "wrong",
      handed: "got null",
    }),
    row(`${place} | no change, then the read`, {
      ...parts,
      line: line(`two(act(), whole(${list}[0]))`),
      act: 'say "act"\n  return 1',
      // (a speaker's own list is read with a warning wherever it stands)
      answer: list === "xs" ? "clean" : "right",
      says: ["act", "got 5"],
    }),
  ];
});

/** A path that what runs later in the line fills, clears or gives another kind. */
const FILLED: readonly Row[] = [
  // V30 §5: a step that is an error when the path is resolved is that error then
  ...(
    [
      ["m[0] =", "m: integer[]?", "null", "m[0] = act()", "m = [1]"],
      ["m[0] +=", "m: integer[]?", "null", "m[0] += act()", "m = [1]"],
      ["rows[0][0] =", "rows: (integer[]?)[]", "[null]", "rows[0][0] = act()", "rows[0] = [1]"],
      [
        "rows[0][0].add",
        "rows: (integer[][]?)[]",
        "[null]",
        "rows[0][0].add(act())",
        "rows[0] = [[1]]",
      ],
      // (the run looks for the method when it resolves the path, before the argument runs)
      ["m.add", "m: integer[]?", "null", "m.add(act())", "m = [1]"],
      ["rows[0].add", "rows: (integer[]?)[]", "[null]", "rows[0].add(act())", "rows[0] = [1]"],
    ] as const
  ).map(([name, declared, value, line, act]) =>
    row(`filled | ${name}`, {
      declaration: DATA["known"]!(declared, value),
      line,
      act: `${act}\n  return 5`,
      answer: "error",
    }),
  ),
  // (V30 §5: the key runs before the path is read)
  ...(
    [
      ["m[act()]", "let r = whole(m[act()])", ["got 1"]],
      ["m[act()] =", "m[act()] = 5", []],
      ["m[act()] +=", "m[act()] += 5", []],
    ] as const
  ).map(([name, line, says]) =>
    row(`filled | ${name}`, {
      declaration: "let m: integer[]? = null",
      line,
      act: "m = [1]\n  return 0",
      answer: "right",
      says,
    }),
  ),
  // V30 §5: a step that is gone when the path is used is that error
  ...(
    [
      ["rows[0][0] =", "rows: (integer[]?)[]", "[[1]]", "rows[0][0] = act()", "null"],
      ["rows[0][0].add", "rows: (integer[][]?)[]", "[[[1]]]", "rows[0][0].add(act())", "null"],
      [
        "rows[0][0].contains",
        "rows: (integer[][]?)[]",
        "[[[1]]]",
        'say "${rows[0][0].contains(act())}"',
        "null",
      ],
      ["rows[0][0] = in a text", "rows: list", "[[1]]", "rows[0][0] = act()", '"x"'],
    ] as const
  ).map(([name, declared, value, line, given]) =>
    row(`gone | ${name}`, {
      declaration: DATA["known"]!(declared, value),
      line,
      act: `rows[0] = ${given}\n  return 5`,
      answer: "wrong",
    }),
  ),
  row("gone and filled again | rows[0][0] =", {
    declaration: "let rows: (integer[]?)[] = [[1]]",
    line: "rows[0][0] = act()",
    act: "rows[0] = null\n  rows[0] = [2]\n  return 5",
    answer: "right",
  }),
  ...(
    [
      ["a list", "xs: list", "[1]", "word(xs[act()])", 'xs = ["a"]\n  return 0'],
      ["a dict", "xs: dict", "dict{a: 1}", "word(xs[act()])", 'xs = dict{a: "a"}\n  return "a"'],
      ["a removal", "xs: list", "[1]", "word(xs.removeAt(act()))", 'xs = ["a"]\n  return 0'],
    ] as const
  ).map(([name, declared, value, line, act]) =>
    row(`another kind | ${name}`, {
      declaration: DATA["known"]!(declared, value),
      line,
      act,
      answer: "right",
      says: ["got a"],
    }),
  ),
];

/** A list tested to hold whole numbers, which a function replaces by a fraction before the line reads it. */
const WHOLE: readonly Row[] = Object.entries({
  known: "[2, 1]",
  "from the host": "hostValue",
}).flatMap(([data, value]) =>
  Object.entries({
    "a key": "let k: integer = p[act()]",
    "take, then its first": "let k: integer = p.take(act())[0]",
    "a parameter": "let r = whole(p[act()])",
    "a key of a key": "say labels[p[act()]]",
  }).map(([use, line]) =>
    row(`${data} | whole numbers | ${use}`, {
      declaration: `let positions: number[] = ${value}\nlet labels = ["zero", "one", "two"]\nlet p = getPositions()\nfunction getPositions {\n  return positions\n}`,
      test: "p is integer[]",
      line,
      act: `p = [2.5]\n  return ${use.startsWith("take") ? 1 : 0}`,
      answer: "wrong",
      ...(data === "known" ? {} : { host: { kind: "list", items: [2, 1] } }),
    }),
  ),
);

const FORM = (options: string): string =>
  `let ns = ${options}\nlet a = askForm "T", fields: { r: ns }, submit: "Go"`;
/** A part of a loaded object and of a form's answer, which a function clears before the line uses it. */
const PARTS: readonly Row[] = (
  [
    [
      "a loaded object's list | contains",
      'let pets = load("pets", default: [{ name: "Rex", tags: [5, 6] }])',
      "pets[0].tags",
      'say "${pets[0].tags.contains(act())}"',
      "1",
    ],
    ["a form's text | contains", FORM('["ab", "b"]'), "a.r", 'say "${a.r.contains(act())}"', '"a"'],
  ] as const
).map(([name, declaration, path, line, gives]) =>
  row(name, {
    declaration,
    test: `${path} != null`,
    line,
    act: `${path} = null\n  return ${gives}`,
    answer: "wrong",
  }),
);

/** What a run of the line does that V30 does not ask, or `null`. */
function fault({ files, at, answer, says, host }: Row): string | null {
  const globals = host === undefined ? {} : { hostValue: host };
  const { diagnostics, runs } = compileAndPlayVariants(files, [], {}, "1", null, false, globals);
  const here = diagnostics.filter(
    (one) => one.path === "main.tease" && one.span.start.line + 1 === at,
  );
  const elsewhere = diagnostics.find((one) => one.severity === "error" && !here.includes(one));
  if (elsewhere !== undefined) return `an error elsewhere: ${elsewhere.code}`;
  const erred = here.find((one) => one.severity === "error");
  if (answer === "clean" && here.length > 0) return `a needless ${here[0]!.code}`;
  if (answer === "error") return erred === undefined ? "no error" : null;
  if (erred !== undefined) return answer === "wrong" ? null : `a false ${erred.code}`;
  const { failure, says: said } = runs[0]!;
  const heard = [...said, ...(failure === null ? [] : [`stop ${failure.code}@${failure.line}`])];
  if (answer !== "wrong")
    return isDeepStrictEqual(heard, [...says, "after"]) ? null : `says ${heard.join(", ")}`;
  if (failure === null) return `goes on, says ${heard.join(", ")}`;
  if (failure.line !== at) return `stops elsewhere: ${heard.join(", ")}`;
  return here.length > 0 ? null : `stops unannounced with ${failure.code}`;
}

for (const [title, rows] of [
  ["a change beside a tested read", [...BESIDE, ...PLACES]],
  [
    "a change inside the path a line uses",
    [...INSIDE, ...ELEMENTS, ...DEFAULTS, ...FILLED, ...WHOLE, ...PARTS],
  ],
] as const)
  test(`${title} is reported where it undoes the test and nowhere else, and a right line runs in order (V30 §5)`, () => {
    const wrong = rows.flatMap((one) => {
      const found = fault(one);
      const held = HELD.find(([names]) => names.test(one.name));
      if (held === undefined) return found === null ? [] : [`${one.name}: ${found}`];
      return found === null ? [`${one.name}: right now, so no longer held under ${held[1]}`] : [];
    });
    assert.deepEqual(wrong, []);
  });

test("a function that says what it was handed is handed the unfit value each wrong row names", () => {
  const wrong = [...BESIDE, ...PLACES, ...ELEMENTS].flatMap(({ name, files, at, reference }) => {
    // (the loaded twin of a known row reads the same, and the compiler proves nothing of it)
    if (reference === undefined || name.startsWith("known |")) return [];
    const { diagnostics, runs } = compileAndPlayVariants(
      [{ path: "main.tease", source: reference.source }, ...files.slice(1)],
      [],
    );
    const run = runs[0];
    if (run === undefined) return [`${name}: ${diagnostics.map((one) => one.code).join(", ")}`];
    const handed =
      run.failure === null
        ? run.says.find((text) => text.startsWith("got "))
        : run.failure.line === at
          ? "stop"
          : `a stop at line ${run.failure.line}`;
    return handed === reference.handed ? [] : [`${name}: handed ${handed}`];
  });
  assert.deepEqual(wrong, []);
});
