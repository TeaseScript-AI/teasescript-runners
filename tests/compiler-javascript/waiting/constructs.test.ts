import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { canonicalText } from "../../helpers/runtime-state-comparison.js";
import { FIXTURE_COMPILE_OPTIONS } from "../../helpers/generated-waiting/waiting-side.js";
import { closing, type Expected, fault, says, stack, waited } from "../played.js";
import { type Row, wrongRow } from "./played-rows.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Waits, timers, paced says, author calls and asks inside the constructs of a file's root or a function's region on
// generated code: each resumes inside its construct (V30 §7, §23, §27), restored at each stop, forked, or as it is.

/** A blocking `timer` of `deadlineMs`, observed at it (V30 §27): a delay the player is shown. */
const timed = (deadlineMs: number): readonly [string, string, string] => [
  `request delay deadlineMs=${deadlineMs} display="visible"`,
  `observe ${deadlineMs}`,
  `completed delay completed deadlineMs=${deadlineMs}`,
];

/**
 * A paced say's reading time, ending at `deadlineMs`: a one-word text of at most 10 characters reads 1,500 + 300 ms
 * (`docs/runtime/INTERACTIONS.md`, "Message reading time").
 */
const paced = (deadlineMs: number): readonly [string, string, string] => [
  `request chatPacingGate deadlineMs=${deadlineMs} skippable=true`,
  `observe ${deadlineMs}`,
  `completed chatPacingGate completed deadlineMs=${deadlineMs}`,
];

/** A wait in a call `call` of `name`, the stack shown at its request; its frames `outer` before it. */
const waitedIn = (
  deadlineMs: number,
  ...frames: readonly (readonly [name: string, call: string])[]
): Expected[] => [waited(deadlineMs)[0], stack(...frames), ...waited(deadlineMs).slice(1)];

/** `askText` of `prompt`, said before its request (V30 §20), answered `test` (`asked`). */
const askedText = (prompt: string, inMain = false): Expected[] => [
  ...says(prompt),
  `request interaction interactionKind="text" expectedResult="string" target="standardChat" ui=${canonicalText(
    { kind: "text", hint: null, accessibleName: { kind: "localizedDefault", key: "answer" } },
    { sortKeys: true },
  )}`,
  ...(inMain ? ["stack"] : []),
  'complete interaction text {"kind":"submittedText","submittedText":"test"}',
  'transcript standardChat "test"',
  'completed interaction completed interactionKind="text" result="test" transcriptText="test"',
];

/** The stack after a call returned to the root. */
const EMPTY = "stack";

/** Each source, ending in `exit`, with its lines; played as it is and restored at each stop. */
const CONSTRUCTS: readonly (readonly [
  source: string,
  lines: readonly Expected[],
  globals?: Row["stores"],
])[] = [
  [
    [
      "global g = 1",
      "let n = 1",
      "if n > 0 {",
      '  say "s", instant',
      "}",
      "if n > 0 {",
      "  timer 1 s",
      '  say "a", instant',
      "  if n < 0 {",
      '    say "t", instant',
      "  } else {",
      '    say "b", instant',
      '    let m = say "x"',
      '    say "c", instant',
      "  }",
      "}",
      "switch n {",
      "  default {",
      "    let a = 2",
      "    wait 1 s",
      "    say a, instant",
      "  }",
      "}",
      "if n > 0 {",
      '  say "d", instant',
      "  wait 2 s",
      "}",
      'say "end", instant',
      "exit",
    ].join("\n"),
    [
      ...says("s"),
      ...timed(1000),
      ...says("a", "b", "x"),
      ...paced(2800),
      ...says("c"),
      ...waited(3800),
      ...says("2", "d"),
      ...waited(5800),
      ...says("end"),
      closing(),
    ],
    { globals: { g: 1 } },
  ],
  [
    [
      "function pause(n) {",
      "  if n > 0 {",
      '    say "in", instant',
      "    wait 1 s",
      "  }",
      "  if n > 0 {",
      "    wait 2 s",
      "  }",
      '  say "out", instant',
      "}",
      "pause(1)",
      "pause(0)",
      "exit",
    ].join("\n"),
    [
      ...says("in"),
      ...waitedIn(1000, ["pause", "pause(1)"]),
      ...waited(3000),
      ...says("out", "out"),
      closing(),
      EMPTY,
    ],
  ],
  [
    [
      "let n = 1",
      "if n > 0 {",
      "  repeat 2 {",
      "    timer 1 s",
      '    say "r", instant',
      "  }",
      "}",
      "for x in [1, 2, 3] {",
      "  if x > 1 {",
      '    let m = say "x"',
      "  }",
      "  if x == 2 {",
      "    continue",
      "  }",
      "  say x, instant",
      "}",
      "let i = 0",
      "while true {",
      "  i = i + 1",
      "  let k = i",
      "  wait 1 s",
      "  if i == 2 {",
      "    break",
      "  }",
      "  say k, instant",
      "}",
      'say "end", instant',
      "exit",
    ].join("\n"),
    [
      ...timed(1000),
      ...says("r"),
      ...timed(2000),
      ...says("r", "1", "x"),
      ...paced(3800),
      ...says("x"),
      ...paced(5600),
      ...says("3"),
      ...waited(6600),
      ...says("1"),
      ...waited(7600),
      ...says("end"),
      closing(),
    ],
  ],
  [
    [
      "repeat 2 {",
      "  while true {",
      "    for x in [1, 2] {",
      "      let n = x",
      "      wait 1 s",
      "      say n, instant",
      "      continue",
      "    }",
      "    break",
      "  }",
      "}",
      "wait 2 s",
      'say "end", instant',
      "exit",
    ].join("\n"),
    [
      ...waited(1000),
      ...says("1"),
      ...waited(2000),
      ...says("2"),
      ...waited(3000),
      ...says("1"),
      ...waited(4000),
      ...says("2"),
      ...waited(6000),
      ...says("end"),
      closing(),
    ],
  ],
  [
    [
      "function slow(v) {",
      "  wait 1 s",
      "  return v * 2",
      "}",
      "let n = 1",
      "if n > 0 {",
      "  let a = slow(1)",
      "  say a, instant",
      "  if n < 0 {",
      '    say "t", instant',
      "  } else {",
      "    say slow(2), instant",
      "  }",
      "}",
      "switch n {",
      "  default {",
      "    let b = slow(3)",
      "    say b, instant",
      "  }",
      "}",
      "for x in [1, 2, 3] {",
      "  let c = slow(x)",
      "  if x == 2 {",
      "    continue",
      "  }",
      "  say c, instant",
      "}",
      "let i = 0",
      "while true {",
      "  i = i + 1",
      "  let d = slow(i)",
      "  if d == 4 {",
      "    break",
      "  }",
      "  say d, instant",
      "}",
      'say "end", instant',
      "exit",
    ].join("\n"),
    [
      ...waitedIn(1000, ["slow", "slow(1)"]),
      ...says("2"),
      ...waitedIn(2000, ["slow", "slow(2)"]),
      ...says("4"),
      ...waitedIn(3000, ["slow", "slow(3)"]),
      ...says("6"),
      ...waitedIn(4000, ["slow", "slow(x)"]),
      ...says("2"),
      ...waited(5000),
      ...waited(6000),
      ...says("6"),
      ...waitedIn(7000, ["slow", "slow(i)"]),
      ...says("2"),
      ...waited(8000),
      ...says("end"),
      closing(),
      EMPTY,
    ],
  ],
  [
    [
      "function slow(n) {",
      "  wait 1 s",
      "  return n + 1",
      "}",
      "function walk(xs) {",
      "  let total = 0",
      "  for x in xs {",
      "    if x > 1 {",
      "      let r = slow(x)",
      "      total = total + r",
      "    }",
      "  }",
      "  return total",
      "}",
      "say walk([1, 2, 3]), instant",
      "exit",
    ].join("\n"),
    [
      ...waitedIn(1000, ["walk", "walk([1, 2, 3])"], ["slow", "slow(x)"]),
      ...waited(2000),
      ...says("7"),
      closing(),
      EMPTY,
    ],
  ],
  ...[1, -1].map(
    (n) =>
      [
        `let n = ${n}\nif n > 0 {\n  say "t", instant\n  wait 1 s\n} else {\n  wait 2 s\n  say "f", instant\n}\nif n > 0 {\n  wait 3 s\n}\nexit`,
        n > 0
          ? [...says("t"), ...waited(1000), ...waited(4000), closing()]
          : [...waited(2000), ...says("f"), closing()],
      ] as const,
  ),
];

test("a wait, a timer, a paced say and an author call in the if ways, scope blocks and loop bodies of a file's root or a function's region resume where they stopped, restored at each stop or not", async () => {
  for (const [files, lines, stores] of CONSTRUCTS)
    assert.equal(
      await wrongRow({
        files,
        lines,
        ways: ["-", "R"],
        ...(stores === undefined ? {} : { stores }),
      }),
      null,
      files,
    );
});

/**
 * A host whose `hostThing(n)` answers `answers[n]`; each play's calls, the `n`s in order, pushed to `calls` (a play
 * calls the host once, `playTrace`).
 */
function answering(answers: readonly SerializableRuntimeValue[], calls: number[][]) {
  return () => {
    const mine: number[] = [];
    calls.push(mine);
    return {
      hostThing: ({ positional }: { positional: readonly unknown[] }) => {
        const n = Number(positional[0]);
        mine.push(n);
        return answers[n] ?? null;
      },
    };
  };
}

test("a frame restored inside an if's way or a loop's body evaluates no condition and no loop expression again", async () => {
  // [the source, the host's answers, the lines, the host calls in order: each condition and loop expression once, the
  // warnings: a host answer comes from outside the script, so each place it reaches checks it when it runs]
  const cases: readonly (readonly [
    string,
    readonly SerializableRuntimeValue[],
    readonly Expected[],
    readonly number[],
    readonly string[],
  ])[] = [
    [
      'if hostThing(0) {\n  if hostThing(1) {\n    say "t", instant\n  } else {\n    wait 1 s\n  }\n  wait 2 s\n}\nexit',
      [true, false],
      [...waited(1000), ...waited(3000), closing()],
      [0, 1],
      ["TSV043", "TSV043"],
    ],
    // The repeat's count and the for's list once; the while's head once per round, its third ending the loop.
    [
      "repeat hostThing(0) {\n  wait 1 s\n}\nfor x in [hostThing(1), 2] {\n  wait 1 s\n}\nlet i = 0\nwhile hostThing(2) and i < 2 {\n  i = i + 1\n  wait 1 s\n}\nexit",
      [2, 1, true],
      [
        ...waited(1000),
        ...waited(2000),
        ...waited(3000),
        ...waited(4000),
        ...waited(5000),
        ...waited(6000),
        closing(),
      ],
      [0, 1, 2, 2, 2],
      ["TSV011", "TSV043"],
    ],
    [
      "function slow {\n  wait 1 s\n  return 1\n}\nif hostThing(0) {\n  let a = slow()\n}\nfor x in [hostThing(1), 2] {\n  let b = slow()\n}\nexit",
      [true, 1],
      [
        ...waitedIn(1000, ["slow", "let a = «slow()»"]),
        ...waitedIn(2000, ["slow", "let b = «slow()»"]),
        ...waited(3000),
        closing(),
        EMPTY,
      ],
      [0, 1],
      ["TSV043"],
    ],
  ];
  for (const [source, answers, lines, called, warnings] of cases) {
    const calls: number[][] = [];
    const row: Row = {
      files: source,
      plan: compileValidPlan(source, FIXTURE_COMPILE_OPTIONS, warnings),
      host: answering(answers, calls),
      lines,
      ways: ["R"],
    };
    assert.equal(await wrongRow(row), null, source);
    assert.deepEqual(calls, [called], source);
  }
});

// Stops in a `while`'s lowered head (`constructCode`'s head switch): `more()` waits and counts its rounds.
const MORE = "let n = 0\nfunction more {\n  wait 1 s\n  n = n + 1\n  return n < 3\n}";
const IN_MORE = ["more", "more()"] as const;

/** Each source, `exit` appended, with its lines and the draws it takes (V30 §8: a say that interpolates a list draws one element). */
const HEADS: readonly (readonly [
  name: string,
  source: string,
  lines: readonly Expected[],
  draws?: number,
])[] = [
  // First, and the table stops at its first failure: a wrong head dispatch can loop without a stop and never return,
  // and this row fails, rather than loops, where a fresh round, a head resume or the clearing of `p` goes wrong.
  [
    "a continue and a break after a head stop",
    `${MORE}\nwhile more() {\n  if n == 1 {\n    continue\n  }\n  break\n}\nsay "\${n}", instant`,
    [...waitedIn(1000, IN_MORE), ...waited(2000), ...says("2"), closing(), EMPTY],
  ],
  // The call ends the head: its completion is the head's last place, `2·at`.
  [
    "a call",
    'function sample {\n  wait 1 s\n  return false\n}\nwhile sample() {\n}\nsay "done", instant',
    [...waitedIn(1000, ["sample", "sample()"]), ...says("done"), closing(), EMPTY],
  ],
  // Each round resumes after the call and, where it reaches the ask, at the ask's await, then passes its consumer's
  // release; the next round starts afresh, and the third's call ends the loop before the ask.
  [
    "a call and an ask",
    `${MORE}\nwhile more() and askText("Again?") != "stop" {\n  say "round \${n}", instant\n}`,
    [
      ...waitedIn(1000, IN_MORE),
      ...askedText("Again?", true),
      ...says("round 1"),
      ...waitedIn(2000, IN_MORE),
      ...askedText("Again?", true),
      ...says("round 2"),
      ...waitedIn(3000, IN_MORE),
      closing(),
      EMPTY,
    ],
  ],
  // A body resume skips that round's head and runs the rest of the body.
  [
    "a body stop before the body's last statement",
    `${MORE}\nwhile more() {\n  wait 1 s\n  say "after \${n}", instant\n}`,
    [
      ...waitedIn(1000, IN_MORE),
      waited(2000)[0],
      EMPTY,
      ...waited(2000).slice(1),
      ...says("after 1"),
      ...waitedIn(3000, IN_MORE),
      waited(4000)[0],
      EMPTY,
      ...waited(4000).slice(1),
      ...says("after 2"),
      ...waitedIn(5000, IN_MORE),
      closing(),
      EMPTY,
    ],
  ],
  [
    "the ask a short-circuit skips until a later round",
    'let k = 0\nwhile k < 2 or askText("A?") == "a" {\n  k = k + 1\n  say "${k}", instant\n}',
    [...says("1", "2"), ...askedText("A?"), closing()],
  ],
  [
    "under an if, a repeat and a while",
    `${MORE}\nlet j = 0\nif j == 0 {\n  repeat 2 {\n    while j < 1 {\n      while more() {\n        say "in \${n}", instant\n      }\n      j = j + 1\n    }\n  }\n}\nsay "\${j}", instant`,
    [
      ...waitedIn(1000, IN_MORE),
      ...says("in 1"),
      ...waited(2000),
      ...says("in 2"),
      ...waited(3000),
      ...says("1"),
      closing(),
      EMPTY,
    ],
  ],
  // Values the lowering holds across the stop: an earlier operand's copy, a method's path, a prompt's operand.
  [
    "an earlier operand the call changes",
    'let xs = [1]\nfunction bump {\n  wait 1 s\n  xs.add(1)\n  return 0\n}\nwhile xs.length + bump() < 4 {\n  say "${xs.length}", instant\n}',
    [
      ...waitedIn(1000, ["bump", "bump()"]),
      ...says("2"),
      ...waited(2000),
      ...says("3"),
      ...waited(3000),
      ...says("4"),
      ...waited(4000),
      closing(),
      EMPTY,
    ],
  ],
  // A method is applied where its path leads after its arguments ran (V30 §5, "A path is resolved once and used where it
  // leads"): each round's `contains` reads the `[k]` the call stored, so the third round ends by `k < 3`; the say of
  // `xs`, then `[3]`, draws its one element.
  [
    "a receiver the call reassigns",
    'let xs = [1, 2]\nlet k = 0\nfunction pick {\n  wait 1 s\n  k = k + 1\n  xs = [k]\n  return k\n}\nwhile xs.contains(pick()) and k < 3 {\n  say "${k}", instant\n}\nsay "${xs}", instant',
    [
      ...waitedIn(1000, ["pick", "pick()"]),
      ...says("1"),
      ...waited(2000),
      ...says("2"),
      ...waited(3000),
      ...says("3"),
      closing(),
      EMPTY,
    ],
    1,
  ],
  [
    "a prompt after a call",
    `${MORE}\nwhile askText("Q \${more()}") != "" and n < 3 {\n  say "\${n}", instant\n}`,
    [
      ...waitedIn(1000, IN_MORE),
      ...askedText("Q true", true),
      ...says("1"),
      ...waitedIn(2000, IN_MORE),
      ...askedText("Q true", true),
      ...says("2"),
      ...waitedIn(3000, IN_MORE),
      ...askedText("Q false", true),
      closing(),
    ],
  ],
  // A `+=`'s kept copy (`referenceCode`) beside the head's stop.
  [
    "a kept copy in the body",
    `${MORE}\nlet s = "a"\nfunction tag {\n  wait 1 s\n  return "t"\n}\nwhile more() {\n  s += tag()\n}\nsay s, instant`,
    [
      ...waitedIn(1000, IN_MORE),
      ...waitedIn(2000, ["tag", "tag()"]),
      ...waitedIn(3000, IN_MORE),
      ...waitedIn(4000, ["tag", "tag()"]),
      ...waitedIn(5000, IN_MORE),
      ...says("att"),
      closing(),
      EMPTY,
    ],
  ],
  // The condition fails after the stop, at its own span: `>` between a text and a number (TSR009).
  [
    "a fault after the stop",
    "function asked {\n  wait 1 s\n  return h\n}\nwhile asked() > 0 {\n}",
    [...waitedIn(1000, ["asked", "asked()"]), fault("TSR009", "operation", "asked() > 0"), EMPTY],
  ],
  // The photo `PlayHost` gives is no `null`, so the loop runs no round; its reference is held among the files, and no
  // camera view is shown, which only `showCamera` does (V30 §22, §33).
  [
    "a capture",
    'while takePhoto() == null {\n  break\n}\nsay "after", instant',
    [
      'request capture capture="photo" tags=null',
      'complete capture {"kind":"captured","media":{"kind":"image","reference":"test-photo-1"}}',
      'completed capture completed result="test-photo-1" capture="photo"',
      'files ["test-photo-1"]',
      ...says("after"),
      closing(),
    ],
  ],
  // A result-bearing say gives its handle, no `null`, after its reading time.
  [
    "a paced say",
    'while (say "x") != null {\n  break\n}\nsay "after", instant',
    [...says("x"), ...paced(1800), ...says("after"), closing()],
  ],
  // Each evaluation of the head plays a medium and waits until it is loaded (V30 §22), the third too, whose body does not
  // run; the host reports each loaded with 10 s once played; `stopAudio` stops all three, which no handle keeps.
  [
    "an async play",
    'let k = 0\nwhile playAudio(file: "a.mp3", async: true) != null and k < 2 {\n  k = k + 1\n}\nstopAudio\nsay "${k}", instant',
    [
      ...[1, 2, 3].flatMap(() => [
        'request media media(media="audio" source="a.mp3" state="running" startAtMs=0 volume=1 repeat={"kind":"once"} cues=[] positionMs=0 elapsedMs=0)',
        'request mediaPlayback until="loaded"',
        'media "a.mp3" running 1 0 null 0',
        'load {"kind":"loaded","durationMs":10000}',
        'completed mediaPlayback completed outcome="loaded"',
        'media "a.mp3" running 1 0 10000 0',
      ]),
      "completed media stopped",
      "completed media stopped",
      "completed media stopped",
      ...says("2"),
      closing(),
      'media "a.mp3" gone',
      'media "a.mp3" gone',
      'media "a.mp3" gone',
    ],
  ],
];

test("a call, an ask, a capture, an async play and a paced say in a while's head stop there and go on in the round, plain, restored at each stop and forked", async () => {
  for (const [name, source, lines, draws] of HEADS)
    assert.equal(
      await wrongRow({
        files: `${source}\nexit`,
        fresh: { seed: 7, globals: { h: "text" } },
        lines,
        ...(draws === undefined ? {} : { draws }),
        ways: ["-", "A", "R"],
      }),
      null,
      name,
    );
});

/** An `else if` chain of `links` links, link `i` taken when `n <= hostThing(i)` (which gives `i`), its way `way(i)`. */
function chainOf(links: number, way: (i: number) => string, last: string): string {
  let text = "";
  for (let i = 0; i < links; i += 1)
    text += `${i === 0 ? "if" : "} else if"} n <= hostThing(${i}) {\n${way(i)}\n`;
  return `${text}} else {\n${last}\n}`;
}

/** The numbers from `from` to `to`, `skipped` left out. */
const upTo = (from: number, to: number, skipped?: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, at) => from + at).filter((each) => each !== skipped);

test("an else if chain of 200 links is one level: a stop in a link's way, in the else way, in a for round that leaves by break or continue and in a function goes on in that way, restored, forked, or both, evaluating no link's condition again", async () => {
  const waits = (stops: readonly number[]) => (i: number) =>
    stops.includes(i)
      ? `say "${i}", instant\nwait 1 s\nsay "after ${i}", instant`
      : `say "${i}", instant`;
  // Every link after the taken one would be taken too, so a way that did not leave the chain says more.
  const last = 'say "else", instant\nwait 1 s';
  // Link 100's condition calls a function, which runs before its `if`, and its temporary is cleared on each of its
  // ways: so it is no link of a chain, but an `if` between the chain before it and the one in its false way.
  const called = (text: string): string =>
    `function half(x) {\n  return x / 2\n}\n${text.replace("n <= hostThing(100)", "n <= half(200)")}`;
  // Each with how many switches its deepest place passes through: the region's, each held way's around it, its own; its
  // lines, the host calls: each link's condition once, up to the one taken, link 100's by `half`; and its TSV043
  // warnings: a host answer comes from outside the script, so each comparison checks it when it runs (in `pick`, both
  // the host answer and the comparison's result at each condition).
  const sources: readonly (readonly [
    string,
    number,
    readonly Expected[],
    readonly number[],
    number,
  ])[] = [
    ...[150, 199].map(
      (n) =>
        [
          called(
            `let n = ${n}\n${chainOf(200, waits([150, 199]), last)}\nsay "end", instant\nexit`,
          ),
          4,
          [...says(String(n)), ...waited(1000), ...says(`after ${n}`, "end"), closing()],
          upTo(0, n, 100),
          199,
        ] as const,
    ),
    [
      called(`let n = 999\n${chainOf(200, waits([150, 199]), last)}\nsay "end", instant\nexit`),
      4,
      [...says("else"), ...waited(1000), ...says("end"), closing()],
      upTo(0, 199, 100),
      199,
    ],
    // `n` is 0, 60, 120: link 0 says, link 60 waits and continues, link 120 waits and breaks.
    [
      `for x in [0, 1, 2, 3] {\n  let n = x * 60\n${chainOf(200, (i) => (i === 60 ? `wait 1 s\ncontinue` : i === 120 ? `wait 1 s\nbreak` : `say "${i}", instant`), last)}\n  say "round", instant\n}\nexit`,
      3,
      [...says("0", "round"), ...waited(1000), ...waited(2000), closing()],
      [0, ...upTo(0, 60), ...upTo(0, 120)],
      200,
    ],
    [
      `function pick(n) {\n${chainOf(200, waits([70]), last)}\n  return n\n}\nsay pick(70), instant\nsay pick(5), instant\nexit`,
      2,
      [
        ...says("70"),
        ...waitedIn(1000, ["pick", "pick(70)"]),
        ...says("after 70", "70", "5", "5"),
        closing(),
        EMPTY,
      ],
      [...upTo(0, 70), ...upTo(0, 5)],
      400,
    ],
  ];
  const answers = Array.from({ length: 200 }, (_, i) => i);
  const ways = ["-", "R", "A", "RF"] as const;
  for (const [source, switches, lines, called, warnings] of sources) {
    const plan = compileValidPlan(
      source,
      FIXTURE_COMPILE_OPTIONS,
      Array<string>(warnings).fill("TSV043"),
    );
    const program = generateJavaScript(plan);
    // A place's case stands once in each switch it passes through, not once per link.
    const cases = new Map<string, number>();
    for (const found of program.module.matchAll(/^\s*case (\d+):$/gmu))
      cases.set(found[1]!, (cases.get(found[1]!) ?? 0) + 1);
    assert.equal(Math.max(...cases.values()), switches, source.slice(0, 80));
    const calls: number[][] = [];
    assert.equal(
      await wrongRow({
        files: source,
        plan,
        program,
        host: answering(answers, calls),
        lines,
        ways,
      }),
      null,
      source.slice(0, 80),
    );
    assert.deepEqual(
      calls,
      ways.map(() => called),
      source.slice(0, 80),
    );
  }
});
