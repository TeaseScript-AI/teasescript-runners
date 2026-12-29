import type { RandomOutcome } from "../../../src/runtime/random/random-control.js";

// Where a generated session in the Debug form pauses at an author's draw a statement stop stands right before (#3027
// step 6). A case names its draw by its site's text and, at a site drawn more than once, its turn; the expected play
// comes from step 5's immediate choice and from a session without control stepped to the stop.

/** The kinds of region an author's statement stands in. */
export const REGIONS = ["root", "function", "block", "called file"] as const;
/** The phases of the mark the unit's stop is. */
export const PHASES = ["statement", "test", "entry", "round"] as const;
/** How the unit's instruction reaches its draw (`instructionDrawFacts`). */
export const ROUTES = [
  "an operand",
  "the entry after its operands",
  "a staged say's text",
  "a timer's round by the instruction's effect",
] as const;
/** The command the pause interrupts, which the resume finishes. */
export const ROOTS = ["run", "step", "stepToEvent"] as const;
/** What the unit's undo keeps: the counters and the frame, or a copy of the state too (`mayChangeBeforeDraw`). */
export const UNDOS = ["counters", "copy"] as const;

export type Command =
  | readonly ["run"]
  | readonly ["step"]
  | readonly ["stepToEvent"]
  | readonly ["observeTime", number];

/**
 * A draw at the site where the `occurrence`-th text `find` begins (default 1), in the case's `path`, at its `turn`-th
 * draw there (default 1).
 */
export interface DrawAt {
  readonly find: string;
  readonly occurrence?: number;
  readonly turn?: number;
}

export interface StatementCase {
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  /** The file of the draws and the stop; default `main.tease`. */
  readonly path?: string;
  /** Whether the host gives `counter`, which answers 10 at each call. */
  readonly counter?: true;
  readonly target: DrawAt;
  readonly kind: string;
  readonly outcome: RandomOutcome;
  /**
   * The outcome chosen at once at each draw of a site before the target's; `inUnit` when that draw is the unit's own,
   * which the pending record keeps among its forced answers.
   */
  readonly earlier?: DrawAt & { readonly outcome: RandomOutcome; readonly inUnit?: true };
  /** The commands up to and with the one that pauses. */
  readonly commands: readonly Command[];
  /** The commands after the resume. */
  readonly after?: readonly Command[];
  /** The stop the pause stands at: its line in `path`, at its `arrival`-th time (default 1). */
  readonly stop: { readonly line: number; readonly arrival?: number };
  /** The host builtin results the unit called before its draw. */
  readonly journal?: readonly number[];
  readonly region: (typeof REGIONS)[number];
  readonly phase: (typeof PHASES)[number];
  readonly route: (typeof ROUTES)[number];
  /** The pause's command: the last of `commands`; default `run`. */
  readonly root?: (typeof ROOTS)[number];
  readonly undo: (typeof UNDOS)[number];
}

const lines = (...parts: string[]) => parts.join("\n");
const main = (...parts: string[]) => ({ "main.tease": lines(...parts) });
const number = (value: number): RandomOutcome => ({ kind: "number", value });
const run: Command = ["run"];
const step: Command = ["step"];
/** A first Run waits 1 ms, which an observation settles, and a second Run goes on. */
const AFTER_WAIT: readonly Command[] = [run, ["observeTime", 1], run];
const wait = "wait 1 ms";
/** A due repeating timer, which `statement` meets after the block that replaced it. */
const timerDue = (statement: string) =>
  main(
    "let t = timer async 1 s",
    "timer async 5 ms {",
    "  t.stop()",
    "  t = timer(duration: (5..=6) ms, async: true, repeat: true)",
    "}",
    "wait 10 ms",
    statement,
    "wait 10 ms",
    "exit",
  );

/** What the caller says of `g` after the store: both items, with no draw (a list in a text draws one of its items). */
const SHOW = 'say "${g[0]}/${g[1]}", instant';
/** A callee whose drawing statement changes a list before its draw: a copy unit, at line 5 after three lines. */
const CALLEE = [
  "function f: integer {",
  "  let x = items.removeFirst() + randomInteger(1..=3)",
  "  return x",
  "}",
];
/**
 * Each root a caller's prepared store can hold while the callee's copy unit runs: the root, the first line, the lines
 * after the callee, which store `f()`'s result into `g` and show it, and the commands after the resume.
 */
const HELD_ROOTS: readonly {
  readonly root: string;
  readonly first: string;
  readonly rest: readonly string[];
  readonly after?: readonly Command[];
}[] = [
  { root: "a global (the globals)", first: "global g = [0, 0]", rest: ["g[0] = f()", SHOW] },
  { root: "a root variable (an activation)", first: "let g = [0, 0]", rest: ["g[0] = f()", SHOW] },
  {
    root: "a function's variable (a slot)",
    first: "let n = 0",
    rest: ["function h {", "  let g = [0, 0]", "  g[0] = f()", `  ${SHOW}`, "}", "h()"],
  },
  {
    root: "a function's variable a block shares (a scope record)",
    first: "let n = 0",
    rest: [
      "function h {",
      "  let g = [0, 0]",
      "  timer(duration: 5 s, async: true, persist: true) {",
      '    say "block ${g[0]}", instant',
      "  }",
      "  g[0] = f()",
      `  ${SHOW}`,
      "}",
      "h()",
      "wait 6 s",
    ],
    after: [["observeTime", 6001], ["run"]],
  },
  {
    root: "a block's variable",
    first: "let n = 0",
    rest: ["if n == 0 {", "  let g = [0, 0]", "  g[0] = f()", `  ${SHOW}`, "}"],
  },
];

export const CASES: readonly StatementCase[] = [
  {
    name: "two draws after a list change, the first chosen at once",
    files: main(
      wait,
      'say "already shown", instant',
      "let rolls = [1, 2]",
      "let x = rolls.removeFirst() + randomInteger(1..=3) + randomInteger(1..=3)",
      'say "${x} ${rolls.length}", instant',
      "exit",
    ),
    target: { find: "randomInteger", occurrence: 2 },
    earlier: { find: "randomInteger", outcome: number(2), inUnit: true },
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    stop: { line: 4 },
    region: "root",
    phase: "statement",
    route: "an operand",
    undo: "copy",
  },
  {
    name: "a function's body",
    files: main(
      wait,
      "function f(x: integer) {",
      "  let n = x + randomInteger(1..=3)",
      "  return n",
      "}",
      "let result = f(4)",
      "say result, instant",
      "exit",
    ),
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    stop: { line: 3 },
    region: "function",
    phase: "statement",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "a block over a parked ask, a variable it shares changed before the draw",
    files: main(
      "let a = [4, 5]",
      "timer async 1 s {",
      "  let x = [a.removeFirst(), randomInteger(1..=3)]",
      "  say x[1], instant",
      "}",
      'let answer = askText "Name?"',
      "exit",
    ),
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(3),
    commands: [run, ["observeTime", 1000], run],
    stop: { line: 3 },
    region: "block",
    phase: "statement",
    route: "an operand",
    undo: "copy",
  },
  {
    name: "a called file's statement under Step, a list changed before the draw",
    files: {
      ...main(wait, 'call "rooms/a.tease"', "exit"),
      "rooms/a.tease": lines(
        "let r = [1, 2]",
        "let x = r.removeFirst() + randomInteger(1..=3)",
        "say x, instant",
        "end",
      ),
    },
    path: "rooms/a.tease",
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(3),
    commands: [step, run, step, ["observeTime", 1], run, step, step, step],
    after: [step],
    stop: { line: 2 },
    region: "called file",
    phase: "statement",
    route: "an operand",
    root: "step",
    undo: "copy",
  },
  {
    name: "a staged say's text after a host builtin and a list change",
    files: main(
      wait,
      'let labels = ["first", "second"]',
      'say "${counter()} ${labels.removeFirst()} ${randomInteger(1..=3)}", 2 s',
      "exit",
    ),
    counter: true,
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    stop: { line: 3 },
    journal: [10],
    region: "root",
    phase: "statement",
    route: "a staged say's text",
    undo: "counters",
  },
  {
    name: "a host builtin on each side of the draw",
    files: main(
      wait,
      "let x = [counter(), randomInteger(1..=3), counter()]",
      'say "${x[0]} ${x[1]} ${x[2]}", instant',
      "exit",
    ),
    counter: true,
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    stop: { line: 2 },
    journal: [10],
    region: "root",
    phase: "statement",
    route: "an operand",
    undo: "copy",
  },
  {
    name: "a prepared path's key",
    files: main(
      wait,
      'let rows = [["a"], ["b"]]',
      'rows[randomInteger(0..=1)][0] = "z"',
      'say "${rows[0][0]}${rows[1][0]}", instant',
      "exit",
    ),
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(1),
    commands: AFTER_WAIT,
    stop: { line: 3 },
    region: "root",
    phase: "statement",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "a permanent button removed before the draw",
    files: main(
      wait,
      'let b = showPermanentButton "Stop" {',
      "}",
      "let gone = [b.remove(), randomInteger(1..=3)]",
      "say gone[1], instant",
      "exit",
    ),
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    stop: { line: 4 },
    region: "root",
    phase: "statement",
    route: "an operand",
    undo: "copy",
  },
  {
    name: "a global list changed in a callee while its caller's store is prepared",
    files: main(
      "global g = [5, 6]",
      wait,
      "let rows = [[0], [0]]",
      "function f {",
      "  let x = [g.removeFirst(), randomInteger(1..=3)]",
      "  return x[1]",
      "}",
      "rows[1][0] = f()",
      'say "${rows[1][0]} ${g.length}", instant',
      "exit",
    ),
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    stop: { line: 5 },
    region: "function",
    phase: "statement",
    route: "an operand",
    undo: "copy",
  },
  ...HELD_ROOTS.map(({ root, first, rest, after }): StatementCase => ({
    name: `a callee's copy unit while its caller's store holds a reference rooted at ${root}`,
    files: main(first, "let items = [1, 2]", wait, ...CALLEE, ...rest, "exit"),
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    ...(after === undefined ? {} : { after }),
    stop: { line: 5 },
    region: "function",
    phase: "statement",
    route: "an operand",
    undo: "copy",
  })),
  {
    name: "a ranged wait",
    files: main(wait, "wait (1..=3) s", "exit"),
    target: { find: "1..=3" },
    kind: "duration",
    outcome: number(3),
    commands: AFTER_WAIT,
    stop: { line: 2 },
    region: "root",
    phase: "statement",
    route: "the entry after its operands",
    undo: "counters",
  },
  {
    name: "a timer whose label operand changes a list before its duration",
    files: main(
      wait,
      'let names = ["first", "second"]',
      "let t = timer(duration: (1..=3) s, async: true, label: names.removeFirst())",
      'say "${names.length} ${t.label}", instant',
      "wait 5 s",
      "exit",
    ),
    target: { find: "1..=3" },
    kind: "duration",
    outcome: number(3),
    commands: AFTER_WAIT,
    stop: { line: 3 },
    region: "root",
    phase: "statement",
    route: "the entry after its operands",
    undo: "copy",
  },
  {
    name: "a glob call",
    files: {
      ...main(wait, 'call "rooms/*.tease"', "exit"),
      "rooms/a.tease": lines('say "a", instant', "end"),
      "rooms/b.tease": lines('say "b", instant', "end"),
    },
    target: { find: "call" },
    kind: "glob",
    outcome: { kind: "index", index: 1 },
    commands: AFTER_WAIT,
    stop: { line: 2 },
    region: "root",
    phase: "statement",
    route: "the entry after its operands",
    undo: "counters",
  },
  {
    name: "a due repeating timer's pause()",
    files: timerDue("t.pause()"),
    target: { find: "5..=6" },
    kind: "timerRepeat",
    outcome: number(6),
    commands: [run, ["observeTime", 10], run],
    stop: { line: 7 },
    region: "root",
    phase: "statement",
    route: "a timer's round by the instruction's effect",
    undo: "copy",
  },
  {
    name: "a repeat count",
    files: main(
      wait,
      "let n = 0",
      "repeat randomInteger(1..=3) {",
      "  n = n + 1",
      "}",
      "say n, instant",
      "exit",
    ),
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    stop: { line: 3 },
    region: "root",
    phase: "entry",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "a while's test at its third arrival, after two answers of true",
    files: main(
      wait,
      "let n = 0",
      "while chance(50) {",
      "  n = n + 1",
      "}",
      "say n, instant",
      "exit",
    ),
    target: { find: "chance", turn: 3 },
    earlier: { find: "chance", outcome: { kind: "boolean", value: true } },
    kind: "chance",
    outcome: { kind: "boolean", value: false },
    commands: AFTER_WAIT,
    stop: { line: 3, arrival: 3 },
    region: "root",
    phase: "test",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "a draw Step to event pauses at, resumed to its next event",
    files: main(
      wait,
      'save 77 as "kept"',
      "let x = randomInteger(1..=3)",
      'let kept = load("kept", default: 0)',
      'say "${kept} ${x}", instant',
      "exit",
    ),
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(3),
    commands: [step, run, step, ["observeTime", 1], run, step, ["stepToEvent"]],
    after: [step],
    stop: { line: 3 },
    region: "root",
    phase: "statement",
    route: "an operand",
    root: "stepToEvent",
    undo: "counters",
  },
  {
    name: "a loop's body",
    files: main(
      wait,
      "global n = 0",
      "repeat 2 {",
      "  n = n + 1",
      "  if n == 2 {",
      "    let x = randomInteger(1..=3)",
      '    say "${n} ${x}", instant',
      "  }",
      "}",
      "exit",
    ),
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    stop: { line: 6 },
    region: "root",
    phase: "statement",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "a method receiver",
    files: main(
      wait,
      'let rows = [["a"], ["b"]]',
      'rows[randomInteger(0..=1)].add("z")',
      'say "${rows[0].length}${rows[1].length}", instant',
      "exit",
    ),
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(1),
    commands: AFTER_WAIT,
    stop: { line: 3 },
    region: "root",
    phase: "statement",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "a speaker's list changed before the draw",
    files: main(
      "speaker dom {",
      '  names: ["a", "b"]',
      "}",
      wait,
      "let x = [dom.names.removeFirst().length, randomInteger(1..=3)]",
      'say "${x[1]} ${dom.names.length}", instant',
      "exit",
    ),
    target: { find: "randomInteger" },
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    stop: { line: 5 },
    region: "root",
    phase: "statement",
    route: "an operand",
    undo: "copy",
  },
  {
    name: "a glob goto whose cleanup ends a timer",
    files: {
      ...main(wait, 'timer async 5 s { say "late", instant }', 'goto "rooms/*.tease"'),
      "rooms/a.tease": lines('say "a", instant', "exit"),
      "rooms/b.tease": lines('say "b", instant', "exit"),
    },
    target: { find: "goto" },
    kind: "glob",
    outcome: { kind: "index", index: 1 },
    commands: AFTER_WAIT,
    stop: { line: 3 },
    region: "root",
    phase: "statement",
    route: "the entry after its operands",
    undo: "counters",
  },
];
/** Members a case cannot have, with the reason. */
export const IMPOSSIBLE: Readonly<Record<string, string>> = {
  "phase round":
    "a round's arrival at its loop runs the next round's advance, which draws nothing: a `for` source and a " +
    "`repeat` count are drawn once, after the entry mark, and a `while` has a test mark instead",
};
