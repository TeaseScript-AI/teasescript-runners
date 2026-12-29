import type { RandomOutcome } from "../../../src/runtime/random/random-control.js";
import type { DrawAt } from "./paused-statements.cases.js";

// Where a generated session in the Debug form pauses at an author's draw whose instruction no statement mark stands
// before, at that instruction's unit row (`debug.units`, #3027 step 6). The expected pause is the interpreter's on the
// same plan; the expected plays are step 5's immediate choice and the session without control.

/** The kinds of region the row's instruction stands in. */
export const REGIONS = ["root", "function", "block", "called file"] as const;
/** What of the row's statement runs before its instruction: why no mark stands right before it. */
export const BEFORE = [
  "nothing: a parameter default",
  "an earlier parameter default",
  "a call that returned",
  "an earlier lowered instruction",
  "an ask's answer",
] as const;
/** How the row's instruction reaches its draw (`instructionDrawFacts`). */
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
/** Which arrival at the row pauses: the first, or a later one by a loop's way back. */
export const ARRIVALS = ["first", "by a loop's way back"] as const;

export type Command =
  | readonly ["run"]
  | readonly ["step"]
  | readonly ["stepToEvent"]
  | readonly ["observeTime", number]
  | readonly ["answer", string];

export interface RowCase {
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  /** The file of the draw; default `main.tease`. */
  readonly path?: string;
  /** Whether the host gives `counter`, which answers 10 at each call. */
  readonly counter?: true;
  /** The draw that pauses: at `target`'s site, of `kind`, at its `turn`-th draw there (default 1). */
  readonly target: DrawAt;
  readonly kind: string;
  readonly outcome: RandomOutcome;
  /** The commands up to and with the one that pauses, then `after`, the same with no pause. */
  readonly commands: readonly Command[];
  readonly after?: readonly Command[];
  readonly region: (typeof REGIONS)[number];
  readonly before: (typeof BEFORE)[number];
  readonly route: (typeof ROUTES)[number];
  /** The pause's command; default `run`. */
  readonly root?: (typeof ROOTS)[number];
  readonly undo: (typeof UNDOS)[number];
  readonly arrival?: (typeof ARRIVALS)[number];
  /** Under Step to event, whether the command committed an event before the row. */
  readonly eventsBefore?: true;
}

const lines = (...parts: string[]) => parts.join("\n");
const main = (...parts: string[]) => ({ "main.tease": lines(...parts) });
const number = (value: number): RandomOutcome => ({ kind: "number", value });
const run: Command = ["run"];
const step: Command = ["step"];
/** A first Run waits 1 ms, which an observation settles, and a second Run goes on. */
const AFTER_WAIT: readonly Command[] = [run, ["observeTime", 1], run];
const wait = "wait 1 ms";
const ID = "function id(v: integer): integer { return v }";
const integer = (find = "randomInteger", turn?: number): DrawAt =>
  turn === undefined ? { find } : { find, turn };

export const CASES: readonly RowCase[] = [
  {
    name: "a parameter default, the function's first",
    files: main(
      wait,
      "function f(n: integer = randomInteger(1..=3)) {",
      "  return n",
      "}",
      "let x = f()",
      "say x, instant",
      "exit",
    ),
    target: integer(),
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    region: "function",
    before: "nothing: a parameter default",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "a later default after one that called the host",
    files: main(
      wait,
      "function f(a: integer = counter(), n: integer = randomInteger(1..=3)) {",
      "  return a + n",
      "}",
      "let x = f()",
      "say x, instant",
      "exit",
    ),
    counter: true,
    target: integer(),
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    region: "function",
    before: "an earlier parameter default",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "a default whose guard a given argument skips, taken by the next call",
    files: main(
      wait,
      ID,
      "function f(a: integer, b: integer = id(a) + randomInteger(2..=5)) {",
      "  return a + b",
      "}",
      "say f(1, 2), instant",
      "say f(1), instant",
      "exit",
    ),
    target: integer(),
    kind: "randomInteger",
    outcome: number(5),
    commands: AFTER_WAIT,
    region: "function",
    before: "a call that returned",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "after a call returned in the statement",
    files: main(
      wait,
      "function f {",
      "  return 1",
      "}",
      "let x = f() + randomInteger(1..=3)",
      "say x, instant",
      "exit",
    ),
    target: integer(),
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    region: "root",
    before: "a call that returned",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "after a call, a list changed before the draw, the statement storing into a global",
    files: main(
      "global g = [0, 0]",
      "let items = [1, 2]",
      wait,
      ID,
      "function f: integer {",
      "  let x = id(1) + items.removeFirst() + randomInteger(1..=3)",
      "  return x",
      "}",
      "g[0] = f()",
      'say "${g[0]} ${items.length}", instant',
      "exit",
    ),
    target: integer(),
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    region: "function",
    before: "a call that returned",
    route: "an operand",
    undo: "copy",
  },
  {
    name: "a later instruction's draw after a timer an earlier one started",
    files: main(
      wait,
      "let r = { first: timer(duration: 5 s, async: true), second: randomInteger(1..=3) }",
      "say r.second, instant",
      "exit",
    ),
    target: integer(),
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    region: "root",
    before: "an earlier lowered instruction",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "a later instruction's draw after the first instruction's own draw",
    files: main(
      wait,
      "let r = { a: randomInteger(1..=3), b: timer(duration: 5 s, async: true), c: randomInteger(4..=6) }",
      "say r.c, instant",
      "exit",
    ),
    target: integer("randomInteger(4"),
    kind: "randomInteger",
    outcome: number(6),
    commands: AFTER_WAIT,
    region: "root",
    before: "an earlier lowered instruction",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "a store's value after its prepared path",
    files: main(
      wait,
      "let rows = [1, 2]",
      "rows[0] = randomInteger(1..=3)",
      "say rows[0], instant",
      "exit",
    ),
    target: integer(),
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    region: "root",
    before: "an earlier lowered instruction",
    route: "an operand",
    undo: "copy",
  },
  {
    name: "after an ask's answer in the statement",
    files: main(
      wait,
      'let pair = [askText "Name?", "${randomInteger(1..=3)}"]',
      "say pair[1], instant",
      "exit",
    ),
    target: integer(),
    kind: "randomInteger",
    outcome: number(3),
    commands: [...AFTER_WAIT, ["answer", "Bo"], run],
    region: "root",
    before: "an ask's answer",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "an ask's prompt",
    files: main(wait, 'let a = askText "Pick ${randomInteger(1..=3)}"', "exit"),
    target: integer(),
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    region: "root",
    before: "an earlier lowered instruction",
    route: "a staged say's text",
    undo: "counters",
  },
  {
    name: "a ranged wait after a call",
    files: main(
      wait,
      "function bounds {",
      '  say "before wait", instant',
      "  return 2..=5",
      "}",
      "wait (bounds()) ms",
      "exit",
    ),
    target: { find: "bounds()) ms" },
    kind: "duration",
    outcome: number(5),
    commands: AFTER_WAIT,
    after: [["observeTime", 100], run],
    region: "root",
    before: "a call that returned",
    route: "the entry after its operands",
    undo: "counters",
  },
  {
    name: "a setter's round",
    files: main(
      wait,
      "let t = timer(duration: (1..=3) s, async: true, repeat: true)",
      "t.remaining = 0 s",
      "wait 5 s",
      "exit",
    ),
    target: { find: "1..=3" },
    kind: "timerRepeat",
    outcome: number(3),
    commands: AFTER_WAIT,
    region: "root",
    before: "an earlier lowered instruction",
    route: "a timer's round by the instruction's effect",
    undo: "copy",
  },
  {
    name: "a global timer's setter, its prepared reference rooted at the global",
    files: main(
      "global t = null",
      wait,
      "t = timer(duration: (1..=3) s, async: true, repeat: true)",
      "t.remaining = 0 s",
      "wait 5 s",
      "exit",
    ),
    target: { find: "1..=3" },
    kind: "timerRepeat",
    outcome: number(3),
    commands: AFTER_WAIT,
    region: "root",
    before: "an earlier lowered instruction",
    route: "a timer's round by the instruction's effect",
    undo: "copy",
  },
  {
    name: "a setter's round after a key that drew",
    files: main(
      "let ts = [timer(duration: (1..=3) s, async: true, repeat: true)]",
      wait,
      "ts[randomInteger(0..=0)].remaining = 0 s",
      "wait 5 s",
      "exit",
    ),
    target: { find: "1..=3" },
    kind: "timerRepeat",
    outcome: number(3),
    commands: AFTER_WAIT,
    region: "root",
    before: "an earlier lowered instruction",
    route: "a timer's round by the instruction's effect",
    undo: "copy",
  },
  {
    name: "a due round drawn in a store's path, a draw in its value",
    files: main(
      "let t = timer async 1 s",
      "timer async 5 ms {",
      "  t.stop()",
      "  t = timer(duration: (5..=6) ms, async: true, repeat: true)",
      "}",
      "wait 10 ms",
      "let rows = [0]",
      'rows[("${t.pause()}".length) * 0] = randomInteger(1..=3)',
      "wait 10 ms",
      "exit",
    ),
    target: { find: "5..=6" },
    kind: "timerRepeat",
    outcome: number(6),
    commands: [run, ["observeTime", 10], run],
    region: "root",
    before: "an earlier lowered instruction",
    route: "a timer's round by the instruction's effect",
    undo: "copy",
  },
  {
    name: "a block's statement after a call",
    files: main(
      ID,
      "timer async 1 ms {",
      "  let z = [id(1), randomInteger(1..=3)]",
      '  say "${z[1]}", instant',
      "}",
      "wait 1 s",
      "exit",
    ),
    target: integer(),
    kind: "randomInteger",
    outcome: number(3),
    commands: [run, ["observeTime", 1], run],
    after: [["observeTime", 1000], run],
    region: "block",
    before: "a call that returned",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "a called file's statement after a call",
    files: {
      "main.tease": lines(wait, 'call "rooms/a.tease"', "exit"),
      "rooms/a.tease": lines(ID, "let y = id(1) + randomInteger(1..=3)", "say y, instant", "end"),
    },
    path: "rooms/a.tease",
    target: integer(),
    kind: "randomInteger",
    outcome: number(3),
    commands: AFTER_WAIT,
    region: "called file",
    before: "a call that returned",
    route: "an operand",
    undo: "counters",
  },
  {
    name: "a while's head after a call, at its third test",
    files: main(
      wait,
      ID,
      "let n = 0",
      "while id(n) < randomInteger(5..=6) {",
      "  n = n + 1",
      "}",
      'say "${n}", instant',
      "exit",
    ),
    target: integer("randomInteger", 3),
    kind: "randomInteger",
    outcome: number(5),
    commands: AFTER_WAIT,
    region: "root",
    before: "a call that returned",
    route: "an operand",
    undo: "counters",
    arrival: "by a loop's way back",
  },
  {
    name: "a draw three deep under a drawn default, at its third arrival",
    files: main(
      wait,
      ID,
      "function g(a: integer, b: integer = id(a) + randomInteger(0..=1)) {",
      "  let total = 0",
      "  repeat 2 {",
      "    let k = 0",
      "    while k < 2 {",
      "      k = k + id(0) + randomInteger(0..=1)",
      "      total = total + 1",
      "    }",
      "  }",
      "  return total + b",
      "}",
      'say "${g(1)}", instant',
      "exit",
    ),
    target: { find: "randomInteger(0..=1)", occurrence: 2, turn: 3 },
    kind: "randomInteger",
    outcome: number(1),
    commands: AFTER_WAIT,
    region: "function",
    before: "a call that returned",
    route: "an operand",
    undo: "counters",
    arrival: "by a loop's way back",
  },
  {
    name: "after a call returned in the statement, under Step",
    files: main(
      wait,
      "function f {",
      "  return 1",
      "}",
      "let x = f() + randomInteger(1..=3)",
      "say x, instant",
      "exit",
    ),
    target: integer(),
    kind: "randomInteger",
    outcome: number(3),
    commands: [step, run, step, ["observeTime", 1], run, step, step],
    after: [step],
    region: "root",
    before: "a call that returned",
    route: "an operand",
    root: "step",
    undo: "counters",
  },
  {
    name: "under Step to event after the statement's own event, a timer's request",
    files: main(
      wait,
      "let r = { first: timer(duration: 5 s, async: true), second: randomInteger(1..=3) }",
      "say r.second, instant",
      "exit",
    ),
    target: integer(),
    kind: "randomInteger",
    outcome: number(3),
    commands: [step, run, step, ["observeTime", 1], run, ["stepToEvent"]],
    after: [step],
    region: "root",
    before: "an earlier lowered instruction",
    route: "an operand",
    root: "stepToEvent",
    undo: "counters",
    eventsBefore: true,
  },
];

/** Members a case cannot have, with the reason. */
export const IMPOSSIBLE: Readonly<Record<string, string>> = {};
