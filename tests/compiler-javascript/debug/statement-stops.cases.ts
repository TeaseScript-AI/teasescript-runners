import type { PlayOperation } from "../../helpers/expected-play/trace.js";

/**
 * A play of the debug form, stated before it runs: its files, its stops when it stops at every mark (each the source
 * text of its mark's span, in order; a block's statement spans its block), its says (an ask's question is one), and
 * how it ends; the operations it is played with, where not `TIMED`.
 */
export interface StopCase {
  readonly files: Readonly<Record<string, string>>;
  readonly stops: readonly string[];
  readonly says: readonly string[];
  readonly ending: "halted" | "failed" | "running";
  readonly operations?: readonly PlayOperation[];
}

/** A run, then two seconds observed in turn, each followed by a run: the longest wait a case holds. */
export const TIMED: readonly PlayOperation[] = [
  { kind: "run" },
  ...[1000, 2000].flatMap((nowMs): PlayOperation[] => [
    { kind: "observeTime", nowMs, reports: [] },
    { kind: "run" },
  ]),
];

const main = (source: string): Readonly<Record<string, string>> => ({ "main.tease": source });

/** A chain of three links and an `else`, with `n` set to `value`. */
const chain = (value: number): string =>
  [
    `let n = ${value}`,
    "if n == 1 {",
    '  say "one", instant',
    "} else if n == 2 {",
    '  say "two", instant',
    "} else if n == 3 {",
    '  say "three", instant',
    "} else {",
    '  say "other", instant',
    "}",
    "exit",
  ].join("\n");

/** The constructs of the debug form's stops (#4082), each a case. */
export const CASES: Readonly<Record<string, StopCase>> = {
  "a statement over two lines, and an if on one line": {
    files: main('let s = [1,\n  2]\nif true { say "x", instant }\nsay "y", instant\nexit'),
    stops: ["let s = [1,\n  2]", "true", 'say "x", instant', 'say "y", instant', "exit"],
    says: ["x", "y"],
    ending: "halted",
  },
  "a chain taken at its first link": {
    files: main(chain(1)),
    stops: ["let n = 1", "n == 1", 'say "one", instant', "exit"],
    says: ["one"],
    ending: "halted",
  },
  "a chain taken at its second link, a resume at its mark and in its body": {
    files: main(chain(2)),
    stops: ["let n = 2", "n == 1", "n == 2", 'say "two", instant', "exit"],
    says: ["two"],
    ending: "halted",
  },
  "a chain taken at its third link, a resume in its body": {
    files: main(chain(3)),
    stops: ["let n = 3", "n == 1", "n == 2", "n == 3", 'say "three", instant', "exit"],
    says: ["three"],
    ending: "halted",
  },
  "a chain taken at its else": {
    files: main(chain(4)),
    stops: ["let n = 4", "n == 1", "n == 2", "n == 3", 'say "other", instant', "exit"],
    says: ["other"],
    ending: "halted",
  },
  "a link whose condition calls": {
    files: main(
      'function f(x) {\n  return x + 1\n}\nlet n = 2\nif n > 5 {\n  say "big", instant\n} else if f(n) > 2 {\n  say "mid", instant\n} else {\n  say "small", instant\n}\nexit',
    ),
    stops: ["let n = 2", "n > 5", "f(n) > 2", "return x + 1", 'say "mid", instant', "exit"],
    says: ["mid"],
    ending: "halted",
  },
  "an if first in a function's body, then a statement at its end": {
    files: main(
      'function h(v) {\n  if v > 0 {\n    say "pos", instant\n  }\n  say "after", instant\n}\nh(1)\nh(0)\nexit',
    ),
    stops: [
      "h(1)",
      "v > 0",
      'say "pos", instant',
      'say "after", instant',
      "h(0)",
      "v > 0",
      'say "after", instant',
      "exit",
    ],
    says: ["pos", "after", "after"],
    ending: "halted",
  },
  "a switch with a case that runs, and one with none": {
    files: main(
      'let n = 2\nswitch n {\n  case 1 {\n    say "one", instant\n  }\n  case 2 {\n    say "two", instant\n  }\n}\nswitch n {\n  case 5 {\n    say "five", instant\n  }\n}\nexit',
    ),
    stops: ["let n = 2", "n", 'say "two", instant', "n", "exit"],
    says: ["two"],
    ending: "halted",
  },
  "a call in an assignment, and a default that calls": {
    files: main(
      'function g {\n  return 2\n}\nfunction f(x, y = g()) {\n  return x + y\n}\nlet m = 0\nm = f(1)\nif m == 3 {\n  say "three", instant\n}\nexit',
    ),
    stops: [
      "let m = 0",
      "m = f(1)",
      "return 2",
      "return x + y",
      "m == 3",
      'say "three", instant',
      "exit",
    ],
    says: ["three"],
    ending: "halted",
  },
  "a wait, an ask, openUrl and a file call": {
    files: {
      "main.tease":
        'wait 1 s\nlet a = askText("Q?")\nopenUrl("https://example.com")\ncall "b.tease"\nsay a, instant\nexit',
      "b.tease": 'say "b", instant\nend',
    },
    stops: [
      "wait 1 s",
      'let a = askText("Q?")',
      'openUrl("https://example.com")',
      'call "b.tease"',
      'say "b", instant',
      "end",
      "say a, instant",
      "exit",
    ],
    says: ["Q?", "b", "an answer"],
    ending: "halted",
    operations: [
      { kind: "run" },
      { kind: "observeTime", nowMs: 1000, reports: [] },
      { kind: "run" },
      {
        kind: "completeAction",
        request: {
          actionId: 2,
          actionKind: "interaction",
          interactionKind: "text",
          payload: { kind: "submittedText", submittedText: "an answer" },
        },
      },
      { kind: "run" },
      {
        kind: "completeAction",
        request: {
          actionId: 3,
          actionKind: "interaction",
          interactionKind: "url",
          payload: { kind: "opened" },
        },
      },
      { kind: "run" },
    ],
  },
  "a goto to a label": {
    files: main(
      'let n = 0\nlabel top\nn = n + 1\nif n < 2 {\n  goto top\n}\nsay "done", instant\nexit',
    ),
    stops: [
      "let n = 0",
      "n = n + 1",
      "n < 2",
      "goto top",
      "n = n + 1",
      "n < 2",
      'say "done", instant',
      "exit",
    ],
    says: ["done"],
    ending: "halted",
  },
  // `t.stop()` may start a block, so a due boundary's case stands after its statement, where the label's does.
  "a label at a boundary where a block may start": {
    files: main(
      'let t = timer async 1 s {\n  say "t", instant\n}\nlet s = t.stop()\nlabel l\nsay "a", instant\nwait 2 s\nif false {\n  goto l\n}\nexit',
    ),
    stops: [
      'let t = timer async 1 s {\n  say "t", instant\n}',
      "let s = t.stop()",
      'say "a", instant',
      "wait 2 s",
      "false",
      "exit",
    ],
    says: ["a"],
    ending: "halted",
  },
  "a timer's block, which shares a variable of the scope it was started in": {
    files: main(
      'if true {\n  let k = "k"\n  timer async 1 s {\n    say k, instant\n  }\n  wait 2 s\n  say "in", instant\n}\nexit',
    ),
    stops: [
      "true",
      'let k = "k"',
      "timer async 1 s {\n    say k, instant\n  }",
      "wait 2 s",
      "say k, instant",
      'say "in", instant',
      "exit",
    ],
    says: ["k", "in"],
    ending: "halted",
  },
  "the first stop, after the startup's declarations": {
    files: main('global gx = 1\nsay "first", instant\nexit'),
    stops: ['say "first", instant', "exit"],
    says: ["first"],
    ending: "halted",
  },
  "a function with no statement in its body": {
    files: main('function e {\n}\ne()\nsay "after", instant\nexit'),
    stops: ["e()", 'say "after", instant', "exit"],
    says: ["after"],
    ending: "halted",
  },
  "a while without a head, to its last, false test": {
    files: main('let n = 0\nwhile n < 2 {\n  n = n + 1\n}\nsay "done", instant\nexit'),
    stops: [
      "let n = 0",
      "while n < 2 ",
      "n = n + 1",
      "while n < 2 ",
      "n = n + 1",
      "while n < 2 ",
      'say "done", instant',
      "exit",
    ],
    says: ["done"],
    ending: "halted",
  },
  "a while with a call in its head": {
    files: main(
      "let n = 0\nfunction g(v) {\n  return v\n}\nwhile g(n) < 2 {\n  n = n + 1\n}\nexit",
    ),
    stops: [
      "let n = 0",
      "while g(n) < 2 ",
      "return v",
      "n = n + 1",
      "while g(n) < 2 ",
      "return v",
      "n = n + 1",
      "while g(n) < 2 ",
      "return v",
      "exit",
    ],
    says: [],
    ending: "halted",
  },
  "a for loop's authored continue and break": {
    files: main(
      "for x in [1, 2, 3, 4] {\n  if x == 2 {\n    continue\n  }\n  if x == 3 {\n    break\n  }\n  say x, instant\n}\nexit",
    ),
    stops: [
      "for x in [1, 2, 3, 4] ",
      "x == 2",
      "x == 3",
      "say x, instant",
      "for x in [1, 2, 3, 4] ",
      "x == 2",
      "continue",
      "for x in [1, 2, 3, 4] ",
      "x == 2",
      "x == 3",
      "break",
      "exit",
    ],
    says: ["1"],
    ending: "halted",
  },
  "a for loop's body resumed after a wait, its binding changed": {
    files: main("for x in [1, 2] {\n  x = x + 10\n  wait 1 s\n  say x, instant\n}\nexit"),
    stops: [
      "for x in [1, 2] ",
      "x = x + 10",
      "wait 1 s",
      "say x, instant",
      "for x in [1, 2] ",
      "x = x + 10",
      "wait 1 s",
      "say x, instant",
      "for x in [1, 2] ",
      "exit",
    ],
    says: ["11", "12"],
    ending: "halted",
  },
  "a repeat whose count calls, in a function": {
    files: main(
      'function c {\n  return 2\n}\nfunction f {\n  repeat c() {\n    say "f", instant\n  }\n}\nf()\nexit',
    ),
    stops: [
      "f()",
      "repeat c() ",
      "return 2",
      'say "f", instant',
      "repeat c() ",
      'say "f", instant',
      "repeat c() ",
      "exit",
    ],
    says: ["f", "f"],
    ending: "halted",
  },
  "a while in a repeat's body": {
    files: main("repeat 2 {\n  let k = 0\n  while k < 1 {\n    k = k + 1\n  }\n}\nexit"),
    stops: [
      "repeat 2 ",
      "let k = 0",
      "while k < 1 ",
      "k = k + 1",
      "while k < 1 ",
      "repeat 2 ",
      "let k = 0",
      "while k < 1 ",
      "k = k + 1",
      "while k < 1 ",
      "repeat 2 ",
      "exit",
    ],
    says: [],
    ending: "halted",
  },
};
