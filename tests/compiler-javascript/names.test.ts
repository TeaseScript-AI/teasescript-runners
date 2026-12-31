import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { planNames, type NameTarget, type PlanNames, type Variable } from "../../src/plan/names.js";
import { conditionalExpressionPlanChildren } from "../../src/plan/expression-children.js";
import type {
  BinaryExpressionPlan,
  ExpressionPlan,
  InstructionPlan,
} from "../../src/plan/model.js";
import { loadPlay, type PlayStep, playTrace } from "../helpers/expected-play/trace.js";
import { checkNamesAgainstPlan } from "../helpers/plan-names-check.js";
import {
  closing,
  Compared,
  type Expected,
  fault,
  type Files,
  says,
  stack,
  type Stores,
  waited,
  wrongLines,
} from "./played.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// `planNames` decides, for every name the plan reads, which variable it is: generated code reads a local, loop variable
// or parameter by that variable, a top-level variable by its name (`StatedPlay`). The check (`checkNamesAgainstPlan`)
// proves its declarations and reads against the plan; the plays below state what each program gives as V30 says. Each
// program covers a way a name is found.

function compiled(files: Readonly<Record<string, string>>): InstructionPlan {
  const result = compileProject(Object.entries(files).map(([path, source]) => ({ path, source })));
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  assert.notEqual(result.plan, null);
  return result.plan!;
}

const main = (lines: readonly string[]): Record<string, string> => ({
  "main.tease": lines.join("\n"),
});

/** The target of `name` where the instruction of file `path` whose source holds `text` reads it. */
function readOf(
  plan: InstructionPlan,
  files: Readonly<Record<string, string>>,
  path: string,
  text: string,
  name: string,
): NameTarget {
  const offset = files[path]!.indexOf(text);
  const file = plan.files.find((candidate) => candidate.path === path)!;
  const names = planNames(plan);
  for (let index = file.startInstruction; index < file.endInstruction; index += 1) {
    const span = plan.instructions[index]!.span;
    const target = names.readsAt(index).get(name);
    if (span.so <= offset && offset < span.eo && target !== undefined) return target;
  }
  assert.fail(`no instruction at "${text}" reads ${name}`);
}

const PROGRAMS: readonly Readonly<Record<string, string>>[] = [
  // Parameters, defaults, a function's scopes, its file's top level, a global function, a global and a speaker.
  main([
    "global level = 1",
    "speaker guide {",
    '    firstName: "Ann"',
    "}",
    "for k in [1] {",
    "    let q = k",
    "}",
    "let base = 10",
    "function add(a: integer, b: integer = base): integer {",
    "    let c = a + b + level",
    "    if c > 5 {",
    "        let d = c * 2",
    "        return d",
    "    }",
    "    return c",
    "}",
    "global function twice(n: integer): integer {",
    "    let m = n * 2 + level",
    "    return m",
    "}",
    "let x = add(1)",
    "let y = add(1, 2)",
    "let z = twice(x)",
    "speaker guide",
    "let biggest = max(x, y)",
    'say as guide "${x} ${y} ${z} ${biggest}", instant',
    "exit",
  ]),
  // Loops: each round's own variables, `for key, value`, `break` and `continue`, and sibling scopes of one name.
  main([
    "let total = 0",
    "let toys = dict {}",
    'toys["a"] = 1',
    'toys["b"] = 2',
    "for n in [1, 2, 3] {",
    "    let d = n * 2",
    "    if d > 4 {",
    "        break",
    "    }",
    "    total += d",
    "}",
    "for k, v in toys {",
    '    say "${k} ${v}", instant',
    "}",
    "repeat 2 {",
    "    let r = total",
    "    total = r + 1",
    "}",
    "let i = 0",
    "while i < 3 {",
    "    i += 1",
    "    if i == 2 {",
    "        continue",
    "    }",
    "    let w = i",
    "    total += w",
    "}",
    "if total > 0 {",
    "    let a = 1",
    '    say "${a}", instant',
    "} else {",
    "    let a = 2",
    '    say "${a}", instant',
    "}",
    "let a = 3",
    'say "${a}", instant',
    "exit",
  ]),
  // Blocks: the variables they share with the code that creates them, a block in a block, and their own `let`.
  main([
    "function offer(n: integer) {",
    "    let count = 0",
    '    showPermanentButton "Add" {',
    "        count += 1",
    "        n += 1",
    "        let inner = count + n",
    '        say "${inner}", instant',
    "    }",
    "    wait 1 s",
    "    wait 1 s",
    "    wait 1 s",
    '    say "${count}", instant',
    "}",
    "function tally {",
    "    let count = 2",
    '    say "${count}", instant',
    "}",
    "offer(1)",
    "tally()",
    'for name in ["a", "b"] {',
    "    let t = timer async hidden 1 s {",
    "        say name, instant",
    "        let again = timer async hidden 1 s {",
    "            say name, instant",
    "        }",
    "    }",
    "}",
    'let music = playAudio async "music.mp3" {',
    "    finish {",
    "        let same = music",
    '        say "done", instant',
    "    }",
    "}",
    "if true {",
    "    let local = 1",
    "    let tock = timer async hidden 1 s {",
    '        say "${local}", instant',
    "    }",
    "}",
    "wait 30 s",
    "exit",
  ]),
  // A `goto` back to a label runs a top-level `let` again; file calls and a `goto` to a file start activations.
  {
    "main.tease": [
      "global visits = 0",
      "let a = 1",
      "label again",
      "let b = a + 1",
      "a = b",
      "if a < 4 {",
      "    goto again",
      "}",
      'say "${a} ${b}", instant',
      'call "rooms/side.tease"',
      'call "rooms/side.tease"',
      'goto "rooms/last.tease"',
    ].join("\n"),
    "rooms/side.tease": [
      "visits += 1",
      "let s = visits * 5",
      "function local: integer {",
      "    return s",
      "}",
      "let t = local()",
      'say "${t}", instant',
      "end",
    ].join("\n"),
    "rooms/last.tease": ["let e = 1", 'say "${e}", instant', "exit"].join("\n"),
  },
  // A function reads a top-level variable its file sets only later, on ways that do not run; another file has its own.
  {
    "main.tease": [
      "function f: integer {",
      "    return 7 otherwise x",
      "}",
      "function g: boolean {",
      "    return true or x > 0",
      "}",
      "let result = f()",
      "let other = g()",
      "let x = 1",
      'say "${result} ${other} ${x}", instant',
      'call "rooms/other.tease"',
      "exit",
    ].join("\n"),
    "rooms/other.tease": ["let x = 5", 'say "${x}", instant', "end"].join("\n"),
  },
  // Two functions' blocks share a variable of one name, each its own function's.
  main([
    "function first {",
    "    let value = 1",
    "    let job = timer async hidden 1 s { say value, instant }",
    "    wait 2 s",
    "}",
    "function second {",
    "    let value = 2",
    "    let job = timer async hidden 1 s { say value, instant }",
    "    wait 2 s",
    "}",
    "first()",
    "second()",
    "exit",
  ]),
  // Two top-level variables, each read once by its own name.
  main(["let alpha = 163", "let beta = 167", "say alpha, instant", "say beta, instant", "exit"]),
  // A conversion, `fromJson`, a list's `get`, a `load` and an `or`, each once needing its lazy part and once not. (With
  // the file store, `fromJson`'s default is instructions after the call instead.)
  main([
    "function word(text: string): string {",
    "    return text",
    "}",
    "let fallback = 9",
    'let used = toInteger(word("x"), default: fallback)',
    'let unused = toInteger(word("7"), default: fallback)',
    'let parsedUsed = fromJson(word("{"), default: fallback, files: false)',
    'let parsedUnused = fromJson(word("5"), default: fallback, files: false)',
    "let items = [1, 2]",
    "let gotUsed = items.get(5, default: fallback)",
    "let gotUnused = items.get(1, default: fallback)",
    'save 7 as "key"',
    'let loadedUsed: integer = load("missing", default: fallback)',
    'let loadedUnused: integer = load("key", default: fallback)',
    // Read lazily and strictly at one instruction, the name is strict.
    'let mixed = toInteger(word("7"), default: fallback) + fallback',
    "let flag = true",
    "let no = false",
    "let yes = true",
    "let orUsed = no or flag",
    "let orUnused = yes or flag",
    'let mixedLoad: integer = load("key", default: fallback) + fallback',
    "let mixedOr = (no or flag) != flag",
    'say "${used} ${unused} ${parsedUsed} ${parsedUnused} ${gotUsed} ${gotUnused}", instant',
    'say "${loadedUsed} ${loadedUnused} ${mixed} ${orUsed} ${orUnused} ${mixedLoad} ${mixedOr}", instant',
    "exit",
  ]),
  // A message and an ask whose speaker is prepared before their text, which runs a function.
  main([
    "speaker guide {",
    '    firstName: "Ann"',
    "}",
    "let count = 7",
    "function seven: integer {",
    "    return count",
    "}",
    'say as guide "${seven()}", instant',
    'let answer = askText as guide "${seven()}"',
    'say as guide "${speaker.firstName}", instant',
    "exit",
  ]),
];
// The blocks program without its media block, which the generator refuses: a press of "Add" during `offer`'s waits,
// and the loop's rounds 400 ms apart, so that its five expiries fall due apart (4000, 4400, 4800, 5000, 5400 ms).
const SPLIT = main([
  "function offer(n: integer) {",
  "    let count = 0",
  '    showPermanentButton "Add" {',
  "        count += 1",
  "        n += 1",
  "        let inner = count + n",
  '        say "${inner}", instant',
  "    }",
  "    wait 1 s",
  "    wait 1 s",
  "    wait 1 s",
  '    say "${count}", instant',
  "}",
  "function tally {",
  "    let count = 2",
  '    say "${count}", instant',
  "}",
  "offer(1)",
  "tally()",
  'for name in ["a", "b"] {',
  "    let t = timer async hidden 1 s {",
  "        say name, instant",
  "        let again = timer async hidden 1 s {",
  "            say name, instant",
  "        }",
  "    }",
  "    wait 400 ms",
  "}",
  "if true {",
  "    let local = 1",
  "    let tock = timer async hidden 1 s {",
  '        say "${local}", instant',
  "    }",
  "}",
  "wait 30 s",
  "exit",
]);

// Two functions with a parameter of one name and a default each.
const PARAMETERS = main([
  "function left(p: integer = 17): integer {",
  "    return p + 1",
  "}",
  "function right(p: integer = 23): integer {",
  "    return p + 2",
  "}",
  "say left(), instant",
  "say right(29), instant",
  "say right(), instant",
  "exit",
]);

// A block's `x` and the file's, which a function reads lazily before its `let` runs.
const TOP_LEVEL = main([
  "if true {",
  "    let x = 11",
  "}",
  "function f: integer {",
  "    return 7 otherwise x",
  "}",
  "let result = f()",
  "let x = 29",
  "say result, instant",
  "exit",
]);

test("each program's names are the plan's: declarations, kinds, owners, records, shares and reads", () => {
  for (const files of PROGRAMS)
    assert.deepEqual(checkNamesAgainstPlan(compiled(files)), [], Object.keys(files).join(" "));
});

/** A play's steps: a run, then each of `times` observed and run on. */
const served = (...times: readonly number[]): PlayStep[] => [
  { kind: "run" },
  ...times.flatMap((nowMs): PlayStep[] => [
    { kind: "observeTime", nowMs, reports: [] },
    { kind: "run" },
  ]),
];

/** A timer of one second, as written: its request, and its completion. */
const TIMER = [
  'request timer timer(roundDurationMs=1000 display="hidden")',
  "completed timer finished",
] as const;

/**
 * A program played on generated code: its operations, the lines V30 gives it, and the stores it states at its end.
 * Where a read could take another local, loop variable or parameter, the two mostly hold different values a row shows;
 * the static clauses hold every such exchange, also the 6 of 25 that leave their play matching (O5 or O7, job
 * `1122163733843e`).
 */
interface StatedPlay {
  readonly files: Files;
  readonly operations: readonly PlayStep[];
  readonly lines: readonly Expected[];
  readonly stores?: Stores;
}

const PLAYED: Readonly<Record<string, StatedPlay>> = {
  // `add(1)` takes `b = base`: 1 + 10 + 1 = 12 > 5 gives 24 (V30 §11); `twice` reads the global `level`, 24 · 2 + 1;
  // `say as guide` (V30 §37).
  "functions, a global and a speaker": {
    files: PROGRAMS[0]!,
    operations: [{ kind: "run" }],
    lines: ['say "24 4 49 24" as guide "Ann"', closing()],
    stores: {
      variables: { base: 10, x: 24, y: 4, z: 49, biggest: 24 },
      globals: { level: 1, guide: { kind: "speakerReference", identifier: "guide" } },
      speakers: { guide: { firstName: "Ann" } },
    },
  },
  // `break` at `n` = 3 leaves 2 + 4; `repeat 2` adds 2; `while` skips `i` = 2: 12 (V30 §23). A dict in insertion order
  // (V30 §40). The `if`'s `a` and the top level's are siblings (V30 §14).
  loops: {
    files: PROGRAMS[1]!,
    operations: [{ kind: "run" }],
    lines: [...says("a 1", "b 2", "1", "3"), closing()],
    stores: {
      variables: {
        total: 12,
        toys: {
          kind: "dict",
          entries: [
            { key: "a", value: 1 },
            { key: "b", value: 2 },
          ],
        },
        i: 3,
        a: 3,
      },
    },
  },
  // A `goto` back to a label runs the `let` after it again (V30 §26), so `a` and `b` end at 4; a function reads the top
  // level of the entry that called it, each `call` entering its file fresh with its own `s`; `goto` to a file replaces
  // the running one (V30 §29).
  "file calls and a goto": {
    files: PROGRAMS[3]!,
    operations: [{ kind: "run" }],
    lines: [...says("4 4", "5", "10", "1"), closing("rooms/last.tease")],
    // After a `goto` to a file, the root activation is that file's.
    stores: { variables: { e: 1 }, globals: { visits: 2 } },
  },
  // `otherwise` and `or` leave `x` unread where they are decided, so the file's `x`, not yet set, fails nothing
  // (V30 §18, §5, §29); the called file's `x` is its own (V30 §29).
  "unread top-level variables and another file's": {
    files: PROGRAMS[4]!,
    operations: [{ kind: "run" }],
    lines: [...says("7 true 1", "5"), closing()],
    stores: { variables: { result: 7, other: true, x: 1 } },
  },
  // Each function call has its own variables, and its block reads its creator's `value` (V30 §14); a due block runs
  // while the main path waits (V30 §27).
  "two functions' blocks": {
    files: PROGRAMS[5]!,
    operations: served(1000, 2000, 3000, 4000),
    lines: [
      TIMER[0],
      'request delay deadlineMs=2000 display="hidden"',
      stack(["first", "first()"]),
      "observe 1000",
      TIMER[1],
      'say "1"',
      "observe 2000",
      "completed delay completed deadlineMs=2000",
      TIMER[0],
      'request delay deadlineMs=4000 display="hidden"',
      stack(["second", "second()"]),
      "observe 3000",
      TIMER[1],
      'say "2"',
      "observe 4000",
      "completed delay completed deadlineMs=4000",
      closing(),
      "stack",
    ],
  },
  // Two top-level variables of one kind, each read once (V30 §12).
  "two variables": {
    files: PROGRAMS[6]!,
    operations: [{ kind: "run" }],
    lines: [...says("163", "167"), closing()],
  },
  // Each lazy part once needed and once not: a conversion's `default:` (V30 §13), `fromJson`'s, a list's `get`
  // (V30 §16, from 0), a `load`'s (V30 §25), and `or` (V30 §5); `true` and `false` as shown (V30 §16).
  "lazy parts": {
    files: PROGRAMS[7]!,
    operations: [{ kind: "run" }],
    lines: [...says("9 7 9 5 9 2", "9 7 16 true true 16 false"), closing()],
    stores: { storage: { key: 7 } },
  },
  // A prepared speaker, an ask's text running `seven()`, which reads its file's `count` (V30 §14), and the contextual
  // `speaker` (V30 §37), the ask answered with any text (V30 §20).
  "a prepared speaker and an ask": {
    files: PROGRAMS[8]!,
    operations: [
      { kind: "run" },
      (before) => {
        // EVIDENCE: invariant: `projectRecord`'s state is a projected snapshot, whose `foregroundAction` is the open ask.
        const { foregroundAction } = before.at(-1)!.state as {
          foregroundAction: { actionId: number };
        };
        return {
          kind: "completeAction",
          request: {
            actionId: foregroundAction.actionId,
            actionKind: "interaction",
            interactionKind: "text",
            payload: { kind: "submittedText", submittedText: "Bo" },
          },
        };
      },
      { kind: "run" },
    ],
    lines: [
      'say "7" as guide "Ann"',
      'say "7" as guide "Ann"',
      'request interaction interactionKind="text" expectedResult="string" target="standardChat" speakerId=1 ui={"accessibleName":{"key":"answer","kind":"localizedDefault"},"hint":null,"kind":"text"}',
      'complete interaction text {"kind":"submittedText","submittedText":"Bo"}',
      'transcript standardChat "Bo" by 1',
      'completed interaction completed interactionKind="text" result="Bo" transcriptText="Bo"',
      'say "Ann" as guide "Ann"',
      closing(),
    ],
  },
  // A block shares its creator's `count` and `n`, one variable, not a copy; each loop round has its own `name`, which a
  // block in the block shares; a block's own `let` is new each run (V30 §14). The press runs during `offer`'s waits;
  // the five expiries fall due apart, so no two together (V30 §27 gives no order for one deadline).
  "blocks: a press and timers": {
    files: SPLIT,
    operations: [
      { kind: "run" },
      (before) => {
        // EVIDENCE: invariant: the first run's first event is the button's request, a projected `actionRequested`.
        const [{ action }] = before[0]!.events as [{ action: { button: { buttonId: number } } }];
        return { kind: "pressPermanentButton", buttonId: action.button.buttonId };
      },
      ...served(1000, 2000, 3000, 3400, 3800, 4000, 4400, 4800, 5000, 5400, 33800).slice(1),
    ],
    lines: [
      'request permanentButton button(text="Add")',
      'request delay deadlineMs=1000 display="hidden"',
      stack(["offer", "offer(1)"]),
      'button "Add" shown',
      "press",
      'pressed "Add"',
      // The click joins the queued blocks, and the next runtime entry, the observation at 1000, starts the first queued
      // block before the wait's completion (`docs/runtime/TIME-AND-MEDIA.md`, permanent buttons and expiry blocks).
      "observe 1000",
      'say "3"',
      "completed delay completed deadlineMs=1000",
      ...waited(2000),
      ...waited(3000),
      ...says("1", "2"),
      TIMER[0],
      'request delay deadlineMs=3400 display="hidden"',
      "stack",
      "observe 3400",
      "completed delay completed deadlineMs=3400",
      TIMER[0],
      ...waited(3800),
      TIMER[0],
      'request delay deadlineMs=33800 display="hidden"',
      "observe 4000",
      TIMER[1],
      'say "a"',
      TIMER[0],
      "observe 4400",
      TIMER[1],
      'say "b"',
      TIMER[0],
      "observe 4800",
      TIMER[1],
      'say "1"',
      "observe 5000",
      TIMER[1],
      'say "a"',
      "observe 5400",
      TIMER[1],
      'say "b"',
      "observe 33800",
      "completed delay completed deadlineMs=33800",
      closing(),
      // Every permanent button disappears on `exit` (V30 §28).
      'button "Add" removed',
    ],
  },
  // A read of a top-level variable before its file's `let` ran fails (V30 §29, `docs/runtime/ERRORS.md`). Read by name,
  // `x` given `y` would fail alike: O5 holds that.
  "a read before its let": {
    files: main([
      "let y = 7",
      "function f: integer {",
      "    return x",
      "}",
      "let result = f()",
      "let x = 1",
      "say result, instant",
      "exit",
    ]),
    operations: [{ kind: "run" }],
    lines: [fault("TSR070", "read", "return «x»", { message: "'x'" }), stack(["f", "f()"])],
  },
  // Each call has its own variables, a parameter's default among them (V30 §11, §14).
  "two functions' parameters": {
    files: PARAMETERS,
    operations: [{ kind: "run" }],
    lines: [...says("18", "31", "25"), closing()],
  },
  // `otherwise` leaves `x` unread, so the file's `x`, not yet set, fails nothing (V30 §18, §29); the block's `x` is
  // another variable.
  "an unread top-level variable": {
    files: TOP_LEVEL,
    operations: [{ kind: "run" }],
    lines: [...says("7"), closing()],
    stores: { variables: { result: 7, x: 29 } },
  },
};

test("each program reads the variable V30 gives each name: its play's lines and stores", async () => {
  // Generated code reads a top-level variable by its name in its entry's record (`nameRead`), so another top-level
  // target reads the same value; that target still counts in `heldRootWrites`, where it can change what is generated,
  // and O5 checks it.
  const compared = new Compared(Object.entries(PLAYED).map(([name, row]) => [row, name] as const));
  for (const [name, row] of Object.entries(PLAYED)) {
    const plan = compiled(row.files);
    const trace = playTrace({
      build: await loadPlay(plan, generateJavaScript(plan)),
      fresh: { seed: 7 },
      operations: row.operations,
    });
    assert.equal(wrongLines(trace, row.files, row.lines, row.stores), null, name);
    compared.add(row);
  }
  // Each play as declared was compared, once.
  assert.equal(compared.wrong(), null);
});

test("a message or an ask whose speaker was prepared reads no speaker name; its preparation does, always", () => {
  const plan = compiled(PROGRAMS[8]!);
  const names = planNames(plan);
  const at = (kind: string): number[] =>
    plan.instructions.flatMap((instruction, index) =>
      instruction.kind === kind && "speakerTemporary" in instruction ? [index] : [],
    );
  const prepared = [...at("say"), ...at("interaction")];
  assert.ok(at("say").length > 0 && at("interaction").length > 0, JSON.stringify(prepared));
  for (const index of prepared) assert.equal(names.readsAt(index).has("guide"), false);
  for (const kind of ["prepareSaySpeaker", "prepareInteractionSpeaker"])
    assert.ok(
      plan.instructions.some(
        (instruction, index) => instruction.kind === kind && names.readsAt(index).has("guide"),
      ),
      kind,
    );
});

/** An expression plan with only the fields `conditionalExpressionPlanChildren` reads. */
function probe(fields: Readonly<Record<string, unknown>>): ExpressionPlan {
  // A probe holds a kind and the fields the helper reads for it (an operator, a load's key and default, a call's
  // callee and arguments); it reaches no other plan reader.
  // EVIDENCE: fixture: probes reach only `conditionalExpressionPlanChildren`.
  return fields as never;
}

test("the plan's lazy parts are the right side of and, or and otherwise, a load's default and a call's default:", () => {
  const leaf = (name: string): ExpressionPlan => probe({ kind: "identifier", name });
  // Every kind and operator: a part of a new kind, or of another operator, fails here until the table names it.
  const KINDS: Record<ExpressionPlan["kind"], true> = {
    literal: true,
    regex: true,
    duration: true,
    calendarDuration: true,
    identifier: true,
    debugMode: true,
    lastVersion: true,
    testedPath: true,
    playerProfileField: true,
    list: true,
    object: true,
    set: true,
    dict: true,
    group: true,
    template: true,
    property: true,
    index: true,
    call: true,
    unary: true,
    unit: true,
    angleUnit: true,
    binary: true,
    range: true,
    temporary: true,
    preparedReference: true,
    storageLoad: true,
    tagQuery: true,
    typeTest: true,
  };
  const OPERATORS: Record<BinaryExpressionPlan["operator"], true> = {
    "*": true,
    "/": true,
    "%": true,
    "+": true,
    "-": true,
    "==": true,
    "!=": true,
    "<": true,
    "<=": true,
    ">": true,
    ">=": true,
    and: true,
    or: true,
    in: true,
    otherwise: true,
  };
  const probes: ExpressionPlan[] = [];
  for (const kind of Object.keys(KINDS))
    if (kind !== "binary" && kind !== "call" && kind !== "storageLoad")
      probes.push(probe({ kind }));
  for (const operator of Object.keys(OPERATORS))
    probes.push(probe({ kind: "binary", operator, left: leaf("l"), right: leaf("r") }));
  probes.push(probe({ kind: "storageLoad", key: leaf("k"), default: leaf("d"), type: null }));
  for (const callee of [
    { kind: "identifier", name: "toInteger" },
    { kind: "identifier", name: "fromJson" },
    { kind: "property", name: "get", object: leaf("o") },
    { kind: "identifier", name: "max" },
  ])
    probes.push(
      probe({
        kind: "call",
        callee,
        arguments: [
          { kind: "positional", value: leaf("p") },
          { kind: "named", name: "default", value: leaf("d") },
        ],
      }),
    );
  const named = probes.flatMap((probe) => {
    const lazy = conditionalExpressionPlanChildren(probe);
    return lazy.length === 0
      ? []
      : [
          `${probe.kind}${probe.kind === "binary" ? ` ${probe.operator}` : ""}: ${lazy.map((child) => (child.kind === "identifier" ? child.name : child.kind)).join(", ")}`,
        ];
  });
  assert.deepEqual(named, [
    "binary and: r",
    "binary or: r",
    "binary otherwise: r",
    "storageLoad: d",
    "call: d",
    "call: d",
    "call: d",
  ]);
});

test("a block reads the variables it shares as its creator's, and a function its file's top level", () => {
  const blocks = compiled(PROGRAMS[2]!);
  const declared = blocks.instructions.findIndex(
    (instruction) => instruction.kind === "declareBinding" && instruction.name === "count",
  );
  assert.deepEqual(readOf(blocks, PROGRAMS[2]!, "main.tease", "count += 1", "count"), {
    kind: "variable",
    variable: planNames(blocks).declaredAt(declared)[0],
  });
  const outer = readOf(
    blocks,
    PROGRAMS[2]!,
    "main.tease",
    "say name, instant\n        let",
    "name",
  );
  const inner = readOf(blocks, PROGRAMS[2]!, "main.tease", "say name, instant\n        }", "name");
  assert.deepEqual(inner, outer);
  assert.equal(outer.kind === "variable" && outer.variable.kind, "loop");
  const music = readOf(blocks, PROGRAMS[2]!, "main.tease", "let same = music", "music");
  assert.equal(music.kind === "variable" && music.variable.kind, "self");

  const files = compiled(PROGRAMS[3]!);
  const s = readOf(files, PROGRAMS[3]!, "rooms/side.tease", "return s", "s");
  assert.equal(s.kind === "variable" && s.variable.kind, "root");
  const functions = compiled(PROGRAMS[0]!);
  assert.deepEqual(readOf(functions, PROGRAMS[0]!, "main.tease", "n * 2 + level", "level"), {
    kind: "global",
    name: "level",
  });
});

test("an instruction reads an assignment's target, a speaker and what its block shares, not a builtin's name", () => {
  const loops = compiled(PROGRAMS[1]!);
  assert.equal(
    readOf(loops, PROGRAMS[1]!, "main.tease", "total = r + 1", "total").kind,
    "variable",
  );
  const functions = compiled(PROGRAMS[0]!);
  assert.deepEqual(readOf(functions, PROGRAMS[0]!, "main.tease", 'say as guide "', "guide"), {
    kind: "global",
    name: "guide",
  });
  const names = planNames(functions);
  const call = functions.instructions.findIndex(
    (instruction) => instruction.kind === "declareBinding" && instruction.name === "biggest",
  );
  assert.deepEqual([...names.readsAt(call).keys()].sort(), ["x", "y"]);
  const blocks = compiled(PROGRAMS[2]!);
  const button = blocks.instructions.findIndex(
    (instruction) => instruction.kind === "showPermanentButton",
  );
  assert.deepEqual([...planNames(blocks).readsAt(button).keys()].sort(), ["count", "n"]);
});

test("the names check reports two sibling variables merged into one, which every read still finds", () => {
  const plan = compiled(PROGRAMS[1]!);
  const names = planNames(plan);
  const [first, second] = plan.instructions.flatMap((instruction, index) =>
    instruction.kind === "declareBinding" && instruction.name === "a" ? [index] : [],
  );
  const firstA = names.declaredAt(first!)[0]!;
  const secondA = names.declaredAt(second!)[0]!;
  const merge = (target: NameTarget): NameTarget =>
    target.kind === "variable" && target.variable === secondA
      ? { kind: "variable", variable: firstA }
      : target;
  const merged: PlanNames = {
    ...names,
    readsAt: (index) =>
      new Map([...names.readsAt(index)].map(([name, target]) => [name, merge(target)])),
    declaredAt: (index) => (index === second ? [firstA] : names.declaredAt(index)),
  };
  assert.deepEqual(checkNamesAgainstPlan(plan, merged), [
    `O4 instruction ${second}: v${firstA.id} belongs to let ${first} and let ${second}`,
    `O4 v${secondA.id} 'a' has no declaration site in the plan`,
    `O8 instruction ${second}: v${firstA.id} 'a' opens at scope ${firstA.scope.at}, the plan scope ${secondA.scope.at}`,
  ]);
});

test("the names check reports a top-level variable read in another file, a lazy read too", () => {
  // `main.tease`'s three reads of its `x`, two lazy in `f` and `g` and the say's, each given `rooms/other.tease`'s.
  const files = PROGRAMS[4]!;
  const plan = compiled(files);
  const names = planNames(plan);
  // `readOf` resolves the names anew, so its variables are found here by id.
  const [own, other] = [
    readOf(plan, files, "main.tease", "x > 0", "x"),
    readOf(plan, files, "rooms/other.tease", '"${x}"', "x"),
  ].map((read) => {
    assert.ok(read.kind === "variable");
    return names.variables.find((variable) => variable.id === read.variable.id)!;
  });
  assert.notEqual(own, other);
  const reading = plan.instructions.flatMap((_, index) => {
    const read = names.readsAt(index).get("x");
    return read?.kind === "variable" && read.variable === own ? [index] : [];
  });
  assert.equal(reading.length, 3);
  const crossed: PlanNames = {
    ...names,
    readsAt: (index) =>
      new Map(
        [...names.readsAt(index)].map(([name, read]): [string, NameTarget] => [
          name,
          reading.includes(index) && name === "x" ? { kind: "variable", variable: other! } : read,
        ]),
      ),
  };
  assert.deepEqual(
    checkNamesAgainstPlan(plan, crossed),
    reading.map(
      (index) =>
        `O5 instruction ${index}: 'x' is rooms/other.tease's top-level variable, read in main.tease`,
    ),
  );
});

test("the names check reports a global read under another name", () => {
  const functions = compiled(PROGRAMS[0]!);
  const functionNames = planNames(functions);
  const renamed: PlanNames = {
    ...functionNames,
    readsAt: (index) =>
      new Map(
        [...functionNames.readsAt(index)].map(([name, read]): [string, NameTarget] => [
          name,
          name === "level" ? { kind: "global", name: "wrongGlobal" } : read,
        ]),
      ),
  };
  assert.match(checkNamesAgainstPlan(functions, renamed)[0]!, /'level' is read as another name/u);
});

/** `names` with `rewrite` applied to every variable it declares or reads, so a test can plant a wrong identity. */
function rewritten(names: PlanNames, rewrite: (variable: Variable) => Variable): PlanNames {
  const target = (read: NameTarget): NameTarget =>
    read.kind === "variable" ? { kind: "variable", variable: rewrite(read.variable) } : read;
  return {
    ...names,
    variables: names.variables.map(rewrite),
    readsAt: (index) =>
      new Map([...names.readsAt(index)].map(([name, read]) => [name, target(read)])),
    declaredAt: (index) => names.declaredAt(index).map(rewrite),
    sharedBy: (block) =>
      new Map([...names.sharedBy(block)].map(([name, variable]) => [name, rewrite(variable)])),
    selfHandle: (block) => {
      const self = names.selfHandle(block);
      return self === null ? null : rewrite(self);
    },
  };
}

test("each variable's record opens at its region's entry, its scope block or its loop round", () => {
  const scopeOf = (plan: InstructionPlan, name: string, nth = 0): Variable["scope"] =>
    planNames(plan).variables.filter((variable) => variable.name === name)[nth]!.scope;
  const loops = compiled(PROGRAMS[1]!);
  const forN = loops.instructions.findIndex(
    (instruction) =>
      instruction.kind === "loopStart" &&
      instruction.loopKind === "for" &&
      instruction.variable === "n",
  );
  // A loop round's variable and a `let` directly in the body share the round's record.
  assert.deepEqual(scopeOf(loops, "n"), { kind: "loop", at: forN });
  assert.deepEqual(scopeOf(loops, "d"), { kind: "loop", at: forN });
  // A file's top-level variable is a field of its activation record; an `if`'s block opens a record of its own.
  assert.deepEqual(scopeOf(loops, "total"), {
    kind: "region",
    at: loops.files[0]!.startInstruction,
  });
  assert.equal(scopeOf(loops, "a", 0).kind, "scope");
  assert.deepEqual(scopeOf(loops, "a", 2), {
    kind: "region",
    at: loops.files[0]!.startInstruction,
  });
  const functions = compiled(PROGRAMS[0]!);
  const add = functions.functions.find((definition) => definition.name === "add")!;
  // A parameter, with or without its default, opens at its function's entry.
  for (const name of ["a", "b"])
    assert.deepEqual(scopeOf(functions, name), { kind: "region", at: add.entryInstruction });
  assert.equal(scopeOf(functions, "d").kind, "scope");
  const blocks = compiled(PROGRAMS[2]!);
  const media = blocks.functions.find((definition) => definition.selfHandle === "music")!;
  assert.deepEqual(planNames(blocks).selfHandle(media.id)!.scope, {
    kind: "region",
    at: media.entryInstruction,
  });
  // The control: the body's `d` given the file's record instead of the round's.
  const names = planNames(loops);
  const d = names.variables.find((variable) => variable.name === "d")!;
  const moved = { ...d, scope: { kind: "region", at: loops.files[0]!.startInstruction } } as const;
  const declared = loops.instructions.findIndex(
    (instruction) => instruction.kind === "declareBinding" && instruction.name === "d",
  );
  assert.deepEqual(
    checkNamesAgainstPlan(
      loops,
      rewritten(names, (variable) => (variable === d ? moved : variable)),
    ),
    [
      `O8 instruction ${declared}: v${d.id} 'd' opens at region ${moved.scope.at}, the plan loop ${forN}`,
      `O8 v${d.id} 'd' is local and opens at region ${moved.scope.at}`,
    ],
  );
});

test("an id stands for one variable, so a read of the right object is a read of the right id", () => {
  const plan = compiled(PARAMETERS);
  const names = planNames(plan);
  assert.deepEqual(checkNamesAgainstPlan(plan), []);
  const [leftP, rightP] = names.variables.filter((variable) => variable.name === "p");
  // `right`'s `p` given `left`'s id: every object is where it should be, so only the ids tell.
  const aliased = { ...rightP!, id: leftP!.id };
  assert.deepEqual(
    checkNamesAgainstPlan(
      plan,
      rewritten(names, (variable) => (variable === rightP ? aliased : variable)),
    ),
    [`O1 v${leftP!.id} is two variables, 'p' and 'p'`],
  );
});

test("the plan, not planNames, says who owns a declaration: one parameter per function and index", () => {
  const plan = compiled(
    main([
      "function a(p: integer): integer {",
      "    return p",
      "}",
      "function b(p: integer): integer {",
      "    return p",
      "}",
      "say a(31), instant",
      "say b(37), instant",
      "exit",
    ]),
  );
  const names = planNames(plan);
  assert.deepEqual(checkNamesAgainstPlan(plan), []);
  // `b`'s `p` taken for `a`'s: both bindings and both reads agree, so only the owners tell.
  const [first, second] = names.variables.filter((variable) => variable.name === "p");
  const reused = rewritten(names, (variable) => (variable === second ? first! : variable));
  assert.ok(
    checkNamesAgainstPlan(plan, reused).some((mismatch) =>
      new RegExp(`v${first!.id} belongs to parameter \\d+ 0 and parameter \\d+ 0`, "u").test(
        mismatch,
      ),
    ),
  );
});

test("the plan, not planNames, says which let is a file's top-level variable", () => {
  const plan = compiled(TOP_LEVEL);
  const names = planNames(plan);
  assert.deepEqual(checkNamesAgainstPlan(plan), []);
  // The block's `x` taken for the file's, and the file's for the block's: only the kinds tell.
  const [blockX, fileX] = names.variables.filter((variable) => variable.name === "x");
  assert.equal(blockX!.kind, "local");
  assert.equal(fileX!.kind, "root");
  const swapped = rewritten(names, (variable) =>
    variable === blockX
      ? { ...blockX, kind: "root" }
      : variable === fileX
        ? { ...fileX, kind: "local" }
        : variable,
  );
  const mismatches = checkNamesAgainstPlan(plan, swapped);
  assert.ok(mismatches.some((mismatch) => /is root 'x', the plan local 'x'/u.test(mismatch)));
  assert.ok(mismatches.some((mismatch) => /is local 'x', the plan root 'x'/u.test(mismatch)));
});

// A local variable that a timer, a permanent button and an audio block share; no expression of the creating
// instructions holds its name.
const CAPTURES = [
  "function work {",
  "    let n = 1",
  "    n += max(2, 3)",
  "    let job = timer async hidden 1 s { say n, instant }",
  '    showPermanentButton "Read" { say n, instant }',
  '    let sound = playAudio async "sound.mp3" { finish { say n, instant } }',
  "    wait 30 s",
  "}",
  "work()",
  "exit",
].join("\n");

// Every name an instruction finds while it runs and that no expression of the plan holds: read by the instruction
// (`readsAt` lists it), or not a read, with the reason.
const OUTSIDE_EXPRESSIONS: readonly {
  readonly source: string;
  readonly kinds: readonly string[];
  readonly name: string;
  readonly read: boolean;
  readonly why: string;
}[] = [
  {
    source: 'speaker guide {\n    firstName: "Ann"\n}\nspeaker guide\nexit',
    kinds: ["setDefaultSpeaker"],
    name: "guide",
    read: true,
    why: "the default speaker, by its name (V30 §37)",
  },
  {
    source: 'speaker guide {\n    firstName: "Ann"\n}\nsay as guide "Hi", instant\nexit',
    kinds: ["say", "prepareSaySpeaker"],
    name: "guide",
    read: true,
    why: "a message's speaker, by its name",
  },
  {
    source: 'speaker guide {\n    firstName: "Ann"\n}\nlet answer = askText as guide "Name?"\nexit',
    kinds: ["interaction", "prepareInteractionSpeaker"],
    name: "guide",
    read: true,
    why: "an ask's speaker, by its name",
  },
  {
    source: "player.copyFrom(playerProfile)\nsay player, instant\nexit",
    kinds: ["copyPlayerProfile"],
    name: "player",
    read: true,
    why: "the built-in speaker `copyFrom` changes (V30 §37)",
  },
  ...(["startTimer", "showPermanentButton", "playMedia"] as const).map((kind) => ({
    source: CAPTURES,
    kinds: [kind],
    name: "n",
    read: true,
    why: "a variable the created block shares (V30 §14)",
  })),
  {
    source: "let n = 1\nn = 2\nsay n, instant\nexit",
    kinds: ["assign"],
    name: "n",
    read: true,
    why: "an assignment's target",
  },
  {
    source: "let n = 1\nsay n, instant\nexit",
    kinds: ["declareBinding"],
    name: "n",
    read: false,
    why: "a declaration binds its name, and a plan that declares a visible name again is refused; it reads none",
  },
  {
    source: "global level = 1\nsay level, instant\nexit",
    kinds: ["declareGlobal"],
    name: "level",
    read: false,
    why: "as for a let",
  },
  {
    source: 'speaker guide {\n    firstName: "Ann"\n}\nexit',
    kinds: ["declareSpeaker"],
    name: "guide",
    read: false,
    why: "as for a let",
  },
  {
    source: "function f(p: integer) {\n    say p, instant\n}\nf(1)\nexit",
    kinds: ["bindSuppliedParameter"],
    name: "p",
    read: false,
    why: "a parameter's binding is a declaration, as a let's; it reads none",
  },
  {
    source: "function f(p: integer = 3) {\n    say p, instant\n}\nf()\nexit",
    kinds: ["bindDefaultParameter"],
    name: "p",
    read: false,
    why: "as for a supplied parameter",
  },
  {
    source: "let m = max(1, 2)\nsay m, instant\nexit",
    kinds: ["declareBinding"],
    name: "max",
    read: false,
    why: "a callee names a builtin, which is no variable",
  },
];

test("one source per instruction kind that looks a name up outside expressions: readsAt lists it, or the row says why not", () => {
  for (const row of OUTSIDE_EXPRESSIONS) {
    const plan = compiled(main([row.source]));
    const names = planNames(plan);
    const at = plan.instructions.flatMap((instruction, index) =>
      row.kinds.includes(instruction.kind) ? [index] : [],
    );
    assert.ok(at.length > 0, `${row.source}: no ${row.kinds.join(" or ")}`);
    assert.equal(
      at.some((index) => names.readsAt(index).has(row.name)),
      row.read,
      `${row.kinds.join(" or ")} and '${row.name}': ${row.why}`,
    );
    assert.deepEqual(checkNamesAgainstPlan(plan), [], row.source);
  }
});
