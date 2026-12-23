import assert from "node:assert/strict";
import baseTest from "node:test";

import { spanIn } from "../../helpers/type-core-answer-pairs.js";
import {
  closing,
  type Expected,
  exit,
  fault,
  type Files,
  says,
  stack,
  warning,
} from "../played.js";
import { type Row, wrongRow } from "./played-rows.js";
import { Session } from "../../runtime/media/media-session.js";
import {
  completed,
  creatorWrite,
  indent,
  LIST_USES,
  NUMBER_USES,
  OPENERS,
  request,
  type Shared,
  shown,
  shownIn,
  suspended,
} from "./shared-blocks.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Timer blocks and the variables they share with their creator (V30 §14, #3044): each row's lines stated before it
// plays on generated code, plainly, restored at each stop and continued on a fork of the restored session, and forked
// at each stop (#3778).

const WAYS = ["-", "RF", "A"] as const;

/** An asynchronous timer's request, of `ms` a round, visible (V30 §27: a timer with no display is visible). */
const timer = (ms: number, persist = false) =>
  `request timer timer(${persist ? "persist=true " : ""}roundDurationMs=${ms} display="visible")`;
const FINISHED = "completed timer finished";
const STOPPED = "completed timer stopped";
/** A `wait` the main path starts, observed at its deadline. */
const waitedUntil = (ms: number): string[] => [request(ms), `observe ${ms}`, completed(ms)];

/** Where the block stands: a timer's block, or a block nested in one; each waits before it says `x`. */
const PLACES = {
  timer: (use: string) => `timer async 1 ms {\n${indent(use)}\n}`,
  nested: (use: string) =>
    `timer async 1 ms {\n    timer async 1 ms {\n${indent(use, 2)}\n    }\n    wait 5 ms\n}`,
} as const;

/**
 * An opener's row's lines (V30 §14, §27): a block due 1 ms after its maker began, one block at a time, each waits 1 ms
 * before it says, the outer of a nested one 5 ms; a creator's wait stands still while a block runs, and a creator that
 * is a block (`block`) runs first. `block` and `creator` hold what each round's says show.
 */
function openerLines(
  shape: "call" | "loop" | "block",
  place: keyof typeof PLACES,
  call: string,
  block: readonly string[],
  creator: readonly string[],
): Expected[] {
  const f = stack(["f", call]);
  const end = (at: number): Expected[] => [
    request(at + 100),
    "stack",
    ...waitedUntil(at + 100).slice(1),
    closing(),
  ];
  if (shape === "block") {
    // The creator's block runs at 1 ms; its block, due at 2 ms, waits for it to end at 21 ms.
    const own =
      place === "timer"
        ? [request(22), completed(22)]
        : [timer(1), request(26), FINISHED, completed(26), request(27), completed(27)];
    const resumed = place === "timer" ? 71 : 76;
    return [
      timer(1),
      request(50),
      f,
      "observe 50",
      FINISHED,
      timer(1),
      request(21),
      FINISHED,
      completed(21),
      ...says(`creator ${creator[0]!}`),
      ...own,
      ...says(`block ${block[0]!}`),
      `observe ${resumed}`,
      completed(resumed),
      ...end(resumed),
    ];
  }
  // A round starting at `at`: a timer's block runs from 1 to 2 ms after it, a nested one from 6 to 7 ms, behind its
  // outer block from 1 to 6 ms; the creator's wait ends 1 or 6 ms late.
  const round = (at: number, index: number): Expected[] => [
    timer(1),
    request(at + 20),
    ...(index === 0 ? [f] : []),
    `observe ${at + 20}`,
    FINISHED,
    ...(place === "timer"
      ? [request(at + 2), completed(at + 2)]
      : [
          timer(1),
          request(at + 6),
          FINISHED,
          completed(at + 6),
          request(at + 7),
          completed(at + 7),
        ]),
    ...says(`block ${block[index]!}`),
    `observe ${at + (place === "timer" ? 21 : 26)}`,
    completed(at + (place === "timer" ? 21 : 26)),
    ...says(`creator ${creator[index]!}`),
  ];
  const length = place === "timer" ? 21 : 26;
  return shape === "call"
    ? [...round(0, 0), ...end(length)]
    : [...round(0, 0), ...round(length, 1), ...end(2 * length)];
}

test("every opener of a shared record by every use a block makes of it, in a timer's or a nested block, plays as its lines say", async () => {
  const wrong: string[] = [];
  for (const [opener, { head, call, wrap, rounds, shape }] of Object.entries(OPENERS)) {
    const list = typeof rounds[0] !== "number";
    for (const [use, [statement, after]] of Object.entries(list ? LIST_USES : NUMBER_USES))
      for (const place of ["timer", "nested"] as const)
        // The creator writes `x` after it made the block, or does not.
        for (const both of [false, true]) {
          const say = shownIn(rounds[0]!);
          const body = [
            PLACES[place](
              [statement, "wait 1 ms", `say "block ${say}", instant`].filter(Boolean).join("\n"),
            ),
            ...(both ? [creatorWrite(rounds[0]!)[0]] : []),
            "wait 20 ms",
            `say "creator ${say}", instant`,
          ].join("\n");
          // Each round's `x`, the creator's write made: the block's run applies `use` to it, and the creator says what
          // the block left, but a creator that is a block, which says before its block runs (V30 §14: one variable).
          const start = rounds.map((x: Shared) => (both ? creatorWrite(x)[1] : x));
          const blockSays = start.map((x) => shown(after(x)));
          const creatorSays = shape === "block" ? start.map(shown) : blockSays;
          const row: Row = {
            files: `${head} {\n${indent(wrap(body))}\n}\n${call}\nwait 100 ms\nexit`,
            lines: openerLines(shape, place, call, blockSays, creatorSays),
            ways: WAYS,
          };
          const message = await wrongRow(row);
          if (message !== null)
            wrong.push(`${opener} ${use} ${place}${both ? " both" : ""}: ${message}`);
        }
  }
  assert.deepEqual(wrong, []);
});

/** A function's stack frame, `f()` as it is called. */
const F = stack(["f", "f()"]);
/** The lines of a scope's or a round's timers, one due at a stop after it ended, the other later. */
const ENDED_RECORD: readonly Expected[] = [
  timer(1),
  timer(5),
  request(2),
  F,
  "observe 2",
  FINISHED,
  ...says("[2]"),
  completed(2),
  request(12),
  "observe 12",
  FINISHED,
  ...says("[1]"),
  completed(12),
  closing(),
  "stack",
];
/** The lines of two rounds' timers due at 5 ms, each saying its round's `[k]`. */
const TWO_ROUNDS: readonly Expected[] = [
  timer(5),
  timer(5),
  request(10),
  F,
  "observe 10",
  FINISHED,
  ...says("[1]"),
  FINISHED,
  ...says("[2]"),
  completed(10),
  closing(),
  "stack",
];

/**
 * The positions the product's one value per opener does not decide, each of its own, with its lines; the rows that
 * say an interpolated list with their draws (V30 §16, "Lists in text").
 */
const DECIDING: Readonly<Record<string, Pick<Row, "files" | "lines" | "draws">>> = {
  // A default parameter supplied, then left out: the shared default binds only where the field is absent (V30 §11).
  "a default supplied and omitted": {
    files:
      "function f(x = [99]) {\n  timer async 1 ms {\n    x.add(3)\n  }\n  wait 2 ms\n  say x, instant\n}\nf([1])\nf()\nexit",
    lines: [
      timer(1),
      request(2),
      stack(["f", "f([1])"]),
      "observe 2",
      FINISHED,
      completed(2),
      ...says("[1, 3]"),
      timer(1),
      request(4),
      stack(["f", "f()"]),
      "observe 4",
      FINISHED,
      completed(4),
      ...says("[99, 3]"),
      closing(),
      "stack",
    ],
  },
  // A stop after the scope or round ended while another timer of it is pending: the record's slot is unset there.
  "a scope's record at a stop after it": {
    files:
      "function f {\n  if true {\n    let x = [1]\n    let y = [2]\n    timer async 1 ms {\n      say y, instant\n    }\n    timer async 5 ms {\n      say x, instant\n    }\n    wait 2 ms\n  }\n  wait 10 ms\n}\nf()\nexit",
    lines: ENDED_RECORD,
  },
  "a round's record at a stop after it": {
    files:
      "function f {\n  repeat 1 {\n    let x = [1]\n    let y = [2]\n    timer async 1 ms {\n      say y, instant\n    }\n    timer async 5 ms {\n      say x, instant\n    }\n    wait 2 ms\n  }\n  wait 10 ms\n}\nf()\nexit",
    lines: ENDED_RECORD,
  },
  // A `break` or `continue` out of a scope ends it and the round while a timer sharing both is pending: each record's
  // slot is unset on that edge too.
  "a break with a scope's and a round's timer pending": {
    files:
      'function f {\n  repeat 1 {\n    let x = 4\n    if true {\n      let y = 9\n      timer async 5 ms {\n        say "${x} ${y}", instant\n      }\n      wait 1 ms\n      break\n    }\n  }\n  wait 50 ms\n}\nf()\nexit',
    lines: [
      timer(5),
      request(1),
      F,
      "observe 1",
      completed(1),
      request(51),
      "observe 51",
      FINISHED,
      ...says("4 9"),
      completed(51),
      closing(),
      "stack",
    ],
  },
  "a continue with a scope's and a round's timer pending": {
    files:
      'function f {\n  repeat 1 {\n    let x = 4\n    if true {\n      let y = 9\n      timer async 5 ms {\n        say "${x} ${y}", instant\n      }\n      wait 1 ms\n      continue\n    }\n  }\n  wait 50 ms\n}\nf()\nexit',
    lines: [
      timer(5),
      request(1),
      F,
      "observe 1",
      completed(1),
      request(51),
      "observe 51",
      FINISHED,
      ...says("4 9"),
      completed(51),
      closing(),
      "stack",
    ],
  },
  // Two rounds each start a block before any stop: each block has its own round's record, and both are due at 5 ms, in
  // the order they were made (V30 §27, "Time").
  "two for rounds": {
    files:
      "function f {\n  for k in 1..=2 {\n    let x = [k]\n    timer async 5 ms {\n      say x, instant\n    }\n  }\n  wait 10 ms\n}\nf()\nexit",
    lines: TWO_ROUNDS,
  },
  "two for variables": {
    files:
      "function f {\n  for x in 1..=2 {\n    timer async 5 ms {\n      say x, instant\n    }\n  }\n  wait 10 ms\n}\nf()\nexit",
    lines: [
      timer(5),
      timer(5),
      request(10),
      F,
      "observe 10",
      FINISHED,
      ...says("1"),
      FINISHED,
      ...says("2"),
      completed(10),
      closing(),
      "stack",
    ],
  },
  "two repeat rounds": {
    files:
      "function f {\n  let n = 0\n  repeat 2 {\n    n += 1\n    let x = [n]\n    timer async 5 ms {\n      say x, instant\n    }\n  }\n  wait 10 ms\n}\nf()\nexit",
    lines: TWO_ROUNDS,
  },
  "two while rounds": {
    files:
      "function f {\n  let i = 0\n  while i < 2 {\n    let x = [i]\n    timer async 5 ms {\n      say x, instant\n    }\n    i += 1\n  }\n  wait 10 ms\n}\nf()\nexit",
    lines: [
      timer(5),
      timer(5),
      request(10),
      F,
      "observe 10",
      FINISHED,
      ...says("[0]"),
      FINISHED,
      ...says("[1]"),
      completed(10),
      closing(),
      "stack",
    ],
  },
  // A pair's two variables, each bound in the round's record. RECORDED: which element seed 7's two draws select of
  // `[1, 4]` and `[2, 4]`, the first each time; one draw per interpolated list said (V30 §16).
  "a key and value pair": {
    files:
      'function f {\n  for key, x in dict{ a: [1], b: [2] } {\n    timer async 1 ms {\n      x.add(4)\n      say "${key} ${x}", instant\n    }\n    wait 2 ms\n    say x, instant\n  }\n}\nf()\nexit',
    lines: [
      timer(1),
      request(2),
      F,
      "observe 2",
      FINISHED,
      ...says("a 1"),
      completed(2),
      ...says("[1, 4]"),
      timer(1),
      request(4),
      "observe 4",
      FINISHED,
      ...says("b 2"),
      completed(4),
      ...says("[2, 4]"),
      closing(),
      "stack",
    ],
    draws: 2,
  },
  // A nested block's captures: one inherited from its creator's creator, one of its creator's own region. The inner
  // block, due at 2 ms, waits for the outer one to end at 6 ms; `f`'s wait ends 5 ms late. Five draws, one per list
  // said: of `[1]` and `[10]`, one element each; RECORDED: the second of `[1, 2]`, `[10, 20]` and `[1, 2]` again.
  "an inherited and an own record": {
    files:
      'function f {\n  let x = [1]\n  timer async 1 ms {\n    let y = [10]\n    timer async 1 ms {\n      x.add(2)\n      y.add(20)\n      say "inner ${x} ${y}", instant\n    }\n    wait 5 ms\n    say "outer ${x} ${y}", instant\n  }\n  wait 20 ms\n  say "f ${x}", instant\n}\nf()\nexit',
    lines: [
      timer(1),
      request(20),
      F,
      "observe 20",
      FINISHED,
      timer(1),
      request(6),
      FINISHED,
      completed(6),
      ...says("outer 1 10", "inner 2 20"),
      "observe 25",
      completed(25),
      ...says("f 2"),
      closing(),
      "stack",
    ],
    draws: 5,
  },
};

test("a default supplied and omitted, a record past its scope at a stop, successive rounds, a pair and mixed captures play as their lines say", async () => {
  const wrong: string[] = [];
  for (const [name, row] of Object.entries(DECIDING)) {
    const message = await wrongRow({ ...row, ways: WAYS });
    if (message !== null) wrong.push(`${name}: ${message}`);
  }
  assert.deepEqual(wrong, []);
});

test("a block may start after a zero timer, in a default's body, a while's head and an else if chain too, and a store into remaining, at the boundary's case", async () => {
  // A zero timer, or a store of zero into `remaining`, expires its round at once (V30 §27, "Handles"); its block runs at
  // the next boundary, before what follows.
  const zero = 'timer(duration: 0 s, async: true) {\n  say "block", instant\n}';
  const chain = (n: number, link: string, last: string) =>
    `let n = ${String(n)}\nif n == 0 {\n  say "zero", instant\n} else if n == 1 {\n${indent(link)}\n} else {\n${indent(last)}\n}`;
  const once = (ms: number, after: string) => [timer(ms), FINISHED, ...says("block", after)];
  const cases: Readonly<Record<string, readonly [string, readonly Expected[]]>> = {
    "a zero timer": [
      'let u = timer(duration: 0 s, async: true) {\n  say "block", instant\n}\nsay "after", instant',
      once(0, "after"),
    ],
    "a zero timer in an object literal, before its next field": [
      "let n = 1\nlet o = { a: timer async 0 s {\n  n = 2\n}, b: n }\nsay o.b, instant",
      [timer(0), FINISHED, ...says("2")],
    ],
    // Each holds only the boundary's place, which gives it a switch of its own (#3667).
    "a zero timer in a default's body": [
      `function f(x = [${zero}].length + 1) {\n  say "after \${x}", instant\n}\nf()`,
      once(0, "after 2"),
    ],
    "a zero timer in a while's head": [
      `let n = 0\nwhile [${zero}].length + n < 3 {\n  n += 1\n  say "round \${n}", instant\n}`,
      [...once(0, "round 1"), ...once(0, "round 2"), timer(0), FINISHED, ...says("block")],
    ],
    // A chain's one set of case labels holds the place in a link's way and in its last `else` (#3010).
    "a zero timer in an else if link's way": [
      chain(1, `${zero}\nsay "after", instant`, 'say "other", instant'),
      once(0, "after"),
    ],
    "a zero timer in an else if chain's last else": [
      chain(5, 'say "one", instant', `${zero}\nsay "after", instant`),
      once(0, "after"),
    ],
    // A link whose condition is prepared first is no link: its `if` stands in the last way's switch.
    "a zero timer in an else if condition's preparation": [
      `let n = 1\nif n == 0 {\n  say "zero", instant\n} else if [${zero}].length > 0 {\n  say "after", instant\n}`,
      once(0, "after"),
    ],
    "a store into remaining": [
      'let t = timer async 1 s {\n  say "block", instant\n}\nt.remaining = 0 s\nsay "after", instant',
      once(1000, "after"),
    ],
  };
  const wrong: string[] = [];
  for (const [name, [source, lines]] of Object.entries(cases)) {
    const message = await wrongRow({
      files: `${source}\nwait 2 s\nexit`,
      lines: [...lines, ...waitedUntil(2000), closing()],
      ways: WAYS,
    });
    if (message !== null) wrong.push(`${name}: ${message}`);
  }
  assert.deepEqual(wrong, []);
});

test("a zero timer's block starts after the statement that stores its handle, and reads the new timer (#7873)", async () => {
  // The block reads the variable, so the new timer (V30, "Expiry blocks"); it waits, so its creator is saved below it.
  const body = (read: string) => `{\n  say ${read}, instant\n  wait 1 ms\n}`;
  const block = (read: string) => [
    timer(0),
    FINISHED,
    ...says("finished"),
    request(1),
    stack(["timer expiry", body(read), "timer"]),
    ...waitedUntil(1).slice(1),
    ...says("after"),
    request(2001),
    "stack",
    ...waitedUntil(2001).slice(1),
  ];
  const cases: Readonly<Record<string, readonly [string, readonly Expected[]]>> = {
    // The calls leave two temporaries to clear between the timer's start and the store.
    "a let, its length and display from calls": [
      `function none {\n  return 0 s\n}\nfunction shown {\n  return "visible"\n}\nlet t = timer(duration: none(), async: true, display: shown()) ${body("t.state")}`,
      block("t.state"),
    ],
    "an assignment": [
      `let t = timer async 9 s\nt = timer async 0 s ${body("t.state")}`,
      [timer(9000), ...block("t.state")],
    ],
    "a field's store": [
      `let o = { a: timer async 9 s }\no.a = timer async 0 s ${body("o.a.state")}`,
      [timer(9000), ...block("o.a.state")],
    ],
  };
  const wrong: string[] = [];
  for (const [name, [source, lines]] of Object.entries(cases)) {
    const message = await wrongRow({
      files: `${source}\nsay "after", instant\nwait 2 s\nexit`,
      lines: [...lines, closing()],
      ways: WAYS,
    });
    if (message !== null) wrong.push(`${name}: ${message}`);
  }
  assert.deepEqual(wrong, []);
});

/** From 1 to 4 s a timer's block runs, over the load of a sound the script plays at 1 s. */
const BUSY = "timer async 500 ms {\n  timer async 500 ms {\n    wait 3 s\n  }\n}\nwait 1 s\n";

test("a sound's block that comes due while another block runs over its load starts after its handle is stored (#8388)", async () => {
  for (const restoring of [false, true]) {
    const issue = await Session.of(
      `${BUSY}let m = playAudio async "b.mp3" {\n  at 1 s {\n    show()\n  }\n}\nsay "after", instant\nwait 20 s\nexit\nfunction show {\n  say "show \${m.state}", instant\n}`,
      { restoring },
    );
    issue.at(500).at(1000).load(1, 10_000).at(2000, [1, 1000]).at(4000, [1, 3000]);
    // V30 §22, Cues: every block of the sound sees its name, including inside a function.
    assert.deepEqual(issue.said(), ["show running", "after"]);

    // The block stops the bell, not the music `m` held before.
    const bell = await Session.of(
      `let music = playAudio async "music.mp3"\nlet m = music\n${BUSY}m = playAudio async "bell.mp3" {\n  at 1 s {\n    m.stop()\n  }\n}\nsay "music \${music.state}, bell \${m.state}", instant\nexit`,
      { restoring },
    );
    bell.load(1, 10_000).at(500, [1, 500]).at(1000, [1, 1000]).load(2, 10_000);
    bell.at(2000, [1, 2000], [2, 1000]).at(4000, [1, 4000], [2, 3000]);
    assert.deepEqual(bell.said(), ["music running, bell stopped"]);
  }
});

test("a module of generator 92, which asks for no block after that store, plays as it did when it was made (#8388)", async () => {
  // Its block reads no handle, so it was right: it runs before the next line, and is not lost at the exit.
  const source = `let count = 0\n${BUSY}let bell = playAudio async "b.mp3" {\n  at 1 s {\n    count += 1\n  }\n}\nsay "count \${count}", instant\nexit`;
  const question = /if \(rt\.due\(\d+\)\) \{[^}]*\}/gu;
  for (const old of [false, true])
    for (const restoring of [false, true]) {
      const session = await Session.of(source, {
        restoring,
        made: (program) => {
          assert.equal(program.module.match(question)?.length, 1);
          return old
            ? {
                ...program,
                module: program.module.replace(question, ""),
                table: { ...program.table, generator: 92 },
              }
            : program;
        },
      });
      session.at(500).at(1000).load(1, 10_000).at(2000, [1, 1000]).at(4000, [1, 3000]);
      assert.deepEqual(session.said(), ["count 1"], `generator 92: ${old}`);
    }
});

/**
 * A block really queued inside a transition (pre-research of #3718): the script waits 10 ms; at 5 ms a block interrupts
 * that wait and replaces `t` by a 5 ms timer, due at 10 ms, where the older wait wins the tie; the target's `t.pause()`
 * then ends `t`'s round inside the instruction. `t`'s block says `dispatch` and waits; due at 9 ms (`ms` 4), it runs first.
 */
const near = (persist = true, ms = 5) =>
  `let t = timer async 1 s\ntimer async 5 ms {\n  t.stop()\n  t = timer(duration: ${String(ms)} ms, async: true${persist ? ", persist: true" : ""}) {\n    say "dispatch", instant\n    wait 1 ms\n  }\n}\nwait 10 ms\n`;
/** `t`'s block as its frame shows it, from its `{` to its `}`. */
const NEAR_BLOCK = [
  "timer expiry",
  '{\n    say "dispatch", instant\n    wait 1 ms\n  }',
  "timer",
] as const;
/**
 * `near()`'s lines: `t` stopped and made anew by the block at 5 ms; for a 5 ms `t`, up to the main path's wait's end at
 * 10 ms, for another, up to `t`'s request.
 */
const nearLines = (persist = true, ms = 5): Expected[] => [
  timer(1000),
  timer(5),
  request(10),
  "observe 10",
  FINISHED,
  STOPPED,
  timer(ms, persist),
  ...(ms === 5 ? [completed(10)] : []),
];
/**
 * `t`'s round ended at 10 ms inside the instruction; its block says, waits 1 ms and ends, at the destination whose
 * frames stand below it (`frames`), its own frame `block`.
 */
const dispatched = (
  frames: readonly (readonly [name: string | null, call: string, interrupted?: string])[] = [],
  block: readonly [string, string, string] = NEAR_BLOCK,
  said = "dispatch",
): Expected[] => [
  FINISHED,
  ...says(said),
  request(11),
  stack(...frames, block),
  "observe 11",
  completed(11),
];
/** `t`'s block run first, at 9 ms (`near(true, 4)`): the main path's wait ends 1 ms late; `t` is then finished. */
const FIRST: readonly Expected[] = [
  ...nearLines(true, 4),
  FINISHED,
  ...says("dispatch"),
  request(10),
  completed(10),
  "observe 11",
  completed(11),
];
/**
 * A finished timer's `pause()`, at `text`, has no effect and warns (V30 §27, "Handles"), each time a later test or head
 * runs it.
 */
const PAUSED = warning("TSW010", "t.pause()");
const pausedAt = (text: string) => warning("TSW010", text);
/**
 * `END`'s lines: its say, and its `wait 50 ms` from `at`, the stack emptied in the same run where a frame stood, then
 * its `exit`.
 */
const after = (at = 11, stacked = true): Expected[] => [
  ...says("after"),
  request(at + 50),
  ...(stacked ? ["stack"] : []),
  `observe ${at + 50}`,
  completed(at + 50),
  closing(),
];
/** A file call's frame. */
const fileCall = (text: string) => [null, text, "file"] as const;

/** A play: its files, its host globals, and its lines. */
interface Transition {
  readonly files: Files;
  readonly globals?: Readonly<Record<string, string>>;
  readonly lines: readonly Expected[];
  /** Played once, plainly in the release form: no frame stands at the place it guards. */
  readonly plainly?: true;
  /** It fails: played plainly in both forms, the failure ending the play before a destination frame is restored. */
  readonly fails?: true;
}

const G = 'function g(v: integer? = 8) {\n  say "g ${v}", instant\n  wait 2 ms\n}\n';
const R = "function r {\n  return t.pause()\n}\n";
const ROOM = { "room.tease": 'say "room", instant\nwait 5 ms\nsay "room after", instant\nexit' };
const XNULL = { "xnull.tease": 'say "x", instant\nwait 5 ms\nsay "x after", instant\nend' };
const TO_ROOM = (index: string) => `goto script(["room.tease"][${index}])`;
/** The stack of `frames`, each with the file its call stands in (`stack` checks one file's). */
const stackIn = (
  ...frames: readonly (readonly [string | null, string, string, string?])[]
): Expected => ({
  kind: "stack",
  at: (files: Files) =>
    `stack ${frames
      .map(([name, file, text, kind]) => {
        const { start, end } = spanIn(files[file]!, text);
        return `${JSON.stringify(name)}@${start}-${end}${kind === undefined ? "" : ` ${kind}`}`;
      })
      .join(" ")}`,
});

// Where the block starts: above the callee's entry, the caller's completed call or the file's root (a file's,
// V30 §29); blocks run one at a time, and a `goto` that leaves the file entry drops a non-persistent one (V30 §27).
const TRANSITIONS: Readonly<Record<string, Transition>> = {
  "an author call": {
    files: { "main.tease": `${G}${near()}g(t.pause())\nsay "after", instant\nwait 50 ms\nexit` },
    lines: [
      ...nearLines(),
      ...dispatched([["g", "g(t.pause())"]]),
      ...says("g null"),
      request(13),
      stack(["g", "g(t.pause())"]),
      "observe 13",
      completed(13),
      ...after(13),
    ],
  },
  "a value return": {
    files: { "main.tease": `${R}${near()}say "got \${r()}", instant\nwait 50 ms\nexit` },
    lines: [...nearLines(), ...dispatched(), ...says("got null"), ...after().slice(1)],
  },
  "a computed file call": {
    files: {
      "main.tease": `${near()}call script("x\${t.pause()}.tease")\nsay "back", instant\nwait 50 ms\nexit`,
      ...XNULL,
    },
    lines: [
      ...nearLines(),
      ...dispatched([fileCall('call script("x${t.pause()}.tease")')]),
      ...says("x"),
      request(16),
      stack(fileCall('call script("x${t.pause()}.tease")')),
      "observe 16",
      completed(16),
      ...says("x after", "back"),
      ...after(16).slice(1),
    ],
  },
  // The goto leaves main.tease's entry: the 30 ms timer goes, the persistent `t` and its block stay (V30 §27).
  "a computed file goto, its timer persistent": {
    files: {
      "main.tease": `${near()}timer async 30 ms {\n  say "discarded", instant\n}\n${TO_ROOM("[t.pause()].length - 1")}\nexit`,
      ...ROOM,
    },
    lines: [
      ...nearLines(),
      timer(30),
      FINISHED,
      STOPPED,
      ...says("dispatch"),
      request(11),
      stack(NEAR_BLOCK),
      "observe 11",
      completed(11),
      ...says("room"),
      request(16),
      "stack",
      "observe 16",
      completed(16),
      ...says("room after"),
      exit("exit", "room.tease"),
    ],
  },
  "a computed file goto, its timer not persistent": {
    files: {
      "main.tease": `${near(false)}timer async 30 ms {\n  say "discarded", instant\n}\n${TO_ROOM("[t.pause()].length - 1")}\nexit`,
      ...ROOM,
    },
    lines: [
      ...nearLines(false),
      timer(30),
      FINISHED,
      STOPPED,
      ...says("room"),
      ...waitedUntil(15),
      ...says("room after"),
      exit("exit", "room.tease"),
    ],
  },
  // In a block that interrupted the main path's wait, whose action stays parked below: `t`, made before the block's
  // `wait 5 ms`, is due first at 10 ms, so its `pause()` finds it finished; its block waits for this one.
  "a call with a parked action below": {
    files: {
      "main.tease": `${G}let t = timer async 1 s\ntimer async 5 ms {\n  t.stop()\n  t = timer(duration: 5 ms, async: true, persist: true) {\n    say "dispatch", instant\n    wait 1 ms\n  }\n  wait 5 ms\n  g(t.pause())\n  say "block after", instant\n}\nwait 50 ms\nsay "main after", instant\nexit`,
    },
    lines: [
      timer(1000),
      timer(5),
      request(50),
      "observe 50",
      FINISHED,
      STOPPED,
      timer(5, true),
      request(10),
      FINISHED,
      completed(10),
      PAUSED,
      ...says("g null"),
      request(12),
      completed(12),
      ...says("block after", "dispatch"),
      request(13),
      completed(13),
      "observe 58",
      completed(58),
      ...says("main after"),
      closing(),
    ],
  },
  "nested calls": {
    files: {
      "main.tease": `${G}function h(v) {\n  g(v)\n  return 1\n}\n${near()}h(g(t.pause()))\nwait 50 ms\nexit`,
    },
    lines: [
      ...nearLines(),
      ...dispatched([["g", "g(t.pause())"]]),
      ...says("g null"),
      request(13),
      stack(["g", "g(t.pause())"]),
      "observe 13",
      completed(13),
      ...says("g null"),
      request(15),
      stack(["h", "h(g(t.pause()))"], ["g", "g(v)"]),
      "observe 15",
      completed(15),
      ...after(15).slice(1),
    ],
  },
  "nested returns": {
    files: {
      "main.tease": `${R}function s {\n  return [r()].length\n}\n${near()}say "got \${s()}", instant\nwait 50 ms\nexit`,
    },
    lines: [...nearLines(), ...dispatched([["s", "s()"]]), ...says("got 1"), ...after().slice(1)],
  },
  "a file call from a called file": {
    files: {
      "main.tease": 'call script("y.tease")\nsay "back", instant\nwait 50 ms\nexit',
      "y.tease": `${near()}call script("x\${t.pause()}.tease")\nsay "y back", instant\nend`,
      ...XNULL,
    },
    lines: [
      timer(1000),
      timer(5),
      request(10),
      stack(fileCall('call script("y.tease")')),
      "observe 10",
      FINISHED,
      STOPPED,
      timer(5, true),
      completed(10),
      FINISHED,
      ...says("dispatch"),
      request(11),
      stackIn(
        [null, "main.tease", 'call script("y.tease")', "file"],
        [null, "y.tease", 'call script("x${t.pause()}.tease")', "file"],
        ["timer expiry", "y.tease", NEAR_BLOCK[1], "timer"],
      ),
      "observe 11",
      completed(11),
      ...says("x"),
      request(16),
      stackIn(
        [null, "main.tease", 'call script("y.tease")', "file"],
        [null, "y.tease", 'call script("x${t.pause()}.tease")', "file"],
      ),
      "observe 16",
      completed(16),
      ...says("x after", "y back", "back"),
      ...after(16).slice(1),
    ],
  },
  // A failure ends the play; a fault after an operand committed its event: the queued block never runs.
  "a file call to no file": {
    files: { "main.tease": `${near()}call script("z\${t.pause()}.tease")\nexit`, ...XNULL },
    lines: [
      ...nearLines(),
      FINISHED,
      fault("TSR069", "read", 'call script("z${t.pause()}.tease")'),
    ],
    fails: true,
  },
  "a file goto to no file": {
    files: {
      "main.tease": `${near()}goto script(["nowhere.tease"][[t.pause()].length - 1])\nexit`,
      ...ROOM,
    },
    lines: [
      ...nearLines(),
      FINISHED,
      fault("TSR069", "read", 'goto script(["nowhere.tease"][[t.pause()].length - 1])'),
    ],
    fails: true,
  },
  "a call whose argument's check fails": {
    files: {
      "main.tease": `function k(v: integer) {\n  say "k", instant\n}\n${near()}k([h, t.pause()][0])\nexit`,
    },
    globals: { h: "text" },
    lines: [...nearLines(), FINISHED, fault("TSR058", "store", "[h, t.pause()][0]")],
    fails: true,
  },
  "a call whose later argument fails": {
    files: {
      "main.tease": `function k(v, w) {\n  say "k", instant\n}\n${near()}k(t.pause(), [1][3])\nexit`,
    },
    lines: [...nearLines(), FINISHED, fault("TSR025", "key", "[1][«3»])")],
    fails: true,
  },
  "a return whose value fails": {
    files: {
      "main.tease": `function r {\n  return [t.pause(), [1][3]]\n}\n${near()}say r(), instant\nexit`,
    },
    lines: [...nearLines(), FINISHED, fault("TSR025", "key", "[1][«3»]]"), stack(["r", "r()"])],
    fails: true,
  },
  "a file call whose target fails": {
    files: {
      "main.tease": `${near()}call script("x\${t.pause()}\${[1][3]}.tease")\nexit`,
      ...XNULL,
    },
    lines: [...nearLines(), FINISHED, fault("TSR025", "key", "[1][«3»]}")],
    fails: true,
  },
  "a file goto whose target fails": {
    files: { "main.tease": `${near()}${TO_ROOM("[t.pause()].length + 2")}\nexit`, ...ROOM },
    lines: [...nearLines(), FINISHED, fault("TSR025", "key", "[t.pause()].length + 2")],
    fails: true,
  },
};

/**
 * Each play of `table` gives its stated lines: plainly, restored and forked, in both forms; a failing row plainly in
 * both forms; a `plainly` row once, plainly in the release form.
 */
async function playsAsStated(table: Readonly<Record<string, Transition>>): Promise<void> {
  const wrong: string[] = [];
  for (const [name, row] of Object.entries(table)) {
    const message = await wrongRow({
      files: row.files,
      ...(row.globals === undefined ? {} : { fresh: { seed: 7, globals: row.globals } }),
      lines: row.lines,
      ways: row.plainly === true || row.fails === true ? ["-"] : WAYS,
      forms: row.plainly === true ? ["release"] : ["release", "debug"],
    });
    if (message !== null) wrong.push(`${name}: ${message}`);
  }
  assert.deepEqual(wrong, []);
}

test("a block an author call's argument, a return's value or a computed file call's or goto's destination makes due starts at the destination the driver installs, plainly, restored and forked, in both forms", async () => {
  await playsAsStated(TRANSITIONS);
});

// #3717's witness: the block adds to `xs` while `g` waits, and the join stores the value it read before the call
// (V30 §14: "A value read before it is stored as it was").
const JOIN_ACROSS_A_CALL: Readonly<Record<string, Transition>> = {
  "a join whose right side calls a waiting function": {
    files: {
      "main.tease":
        'function g {\n  wait 2 s\n  return 5\n}\nfunction f {\n  let xs = [1]\n  timer async 1 s {\n    xs.add(9)\n    say "block ${xs.length}", instant\n  }\n  xs += [g()]\n  say "after ${xs.length} ${xs[0]} ${xs[1]}", instant\n}\nf()\nexit',
    },
    lines: [
      timer(1000),
      request(2000),
      stack(["f", "f()"], ["g", "g()"]),
      "observe 2000",
      FINISHED,
      ...says("block 2"),
      completed(2000),
      ...says("after 2 1 5"),
      closing(),
      "stack",
    ],
  },
};

test("a join into a variable a block shares stores what it read before its right side's author call, plainly, restored and forked, in both forms (#3717)", async () => {
  await playsAsStated(JOIN_ACROSS_A_CALL);
});

const END = '\nsay "after", instant\nwait 50 ms\nexit';
const main = (source: string, lines: readonly Expected[], fails = false): Transition => ({
  files: { "main.tease": source },
  lines,
  ...(fails ? { fails } : {}),
});
/**
 * A play of `near()` whose block starts at the root, then says each of `said`, or warns where a later test's `pause()`
 * finds `t` finished, and `END`.
 */
const rooted = (
  source: string,
  ...said: readonly (string | Exclude<Expected, string>)[]
): Transition =>
  main(source, [
    ...nearLines(),
    ...dispatched(),
    ...said.flatMap((each): Expected[] => (typeof each === "string" ? says(each) : [each])),
    ...after(),
  ]);
/** The block is set up in the first round, so the second test queues it. */
const later = (bound: number) =>
  `let t = timer async 1 s\nlet n = 0\nwhile [t.pause()].length + n < ${String(bound)} {\n  n += 1\n  if n == 1 {\n    timer async 5 ms {\n      t.stop()\n      t = timer(duration: 5 ms, async: true, persist: true) {\n        say "dispatch", instant\n        wait 1 ms\n      }\n    }\n    wait 10 ms\n  }\n  say "round \${n}", instant\n}`;
const LATER_BLOCK = [
  "timer expiry",
  '{\n        say "dispatch", instant\n        wait 1 ms\n      }',
  "timer",
] as const;
/** `later()`'s lines up to its first round's say: `t` paused at its first test, the block due at 10 ms. */
const laterLines: readonly Expected[] = [
  timer(1000),
  timer(5),
  request(10),
  "observe 10",
  FINISHED,
  STOPPED,
  timer(5, true),
  completed(10),
  ...says("round 1"),
];
/** In a block that interrupted the main path's wait, whose action stays parked below. */
const parked = (target: string) =>
  `let t = timer async 1 s\ntimer async 5 ms {\n  t.stop()\n  t = timer(duration: 5 ms, async: true, persist: true) {\n    say "dispatch", instant\n    wait 1 ms\n  }\n  wait 5 ms\n${indent(target)}\n  say "block after", instant\n}\nwait 50 ms\nsay "main after", instant\nexit`;
/**
 * `parked(target)`'s lines, `texts` the target's says: `t`, made before the block's `wait 5 ms`, is due first at 10 ms,
 * so the target's `pause()` finds it finished; its block runs after this one, and the main path's wait ends 6 ms late.
 */
const parkedLines = (...texts: readonly string[]): Expected[] => [
  timer(1000),
  timer(5),
  request(50),
  "observe 50",
  FINISHED,
  STOPPED,
  timer(5, true),
  request(10),
  FINISHED,
  completed(10),
  PAUSED,
  ...says(...texts, "block after", "dispatch"),
  request(11),
  completed(11),
  "observe 56",
  completed(56),
  ...says("main after"),
  closing(),
];
const LINKS = 'let n = 1\nif n == 0 {\n  say "zero", instant\n}';

// Where the block starts (#3718's pre-research): after a default's bind, before its clears and the next default;
// after an `if`'s or `else if`'s test, on the chosen way before its scope opens; after a `while`'s test, in the opened
// round or past the loop; one at a time, after a running block (V30 §27). A supplied argument skips the default
// (V30 §11). Each false way's place below may share its address with a `call`, `exit`, `fileCall` or label.
const HEADS: Readonly<Record<string, Transition>> = {
  "a default bound, a later one absent": main(
    `function f(x = [t.pause()].length, y = 2) {\n  say "f \${x} \${y}", instant\n}\n${near()}f()${END}`,
    [...nearLines(), ...dispatched([["f", "f()"]]), ...says("f 1 2"), ...after()],
  ),
  "a default bound, its bind the last": main(
    `function f(a, x = [t.pause()].length) {\n  say "f \${a} \${x}", instant\n}\n${near()}f(7)${END}`,
    [...nearLines(), ...dispatched([["f", "f(7)"]]), ...says("f 7 1"), ...after()],
  ),
  // No `pause()` runs: `t`'s round ends at the next boundary, the main path's `wait 50 ms`.
  "a default supplied": {
    ...main(
      `function f(x = [t.pause()].length) {\n  say "f \${x}", instant\n}\n${near()}f(5)${END}`,
      [
        ...nearLines(),
        ...says("f 5", "after"),
        request(60),
        FINISHED,
        ...says("dispatch"),
        request(11),
        stack(NEAR_BLOCK),
        suspended(60, 10),
        "observe 11",
        completed(11),
        "stack",
        "resumed",
        "observe 61",
        completed(61),
        closing(),
      ],
    ),
    plainly: true,
  },
  // Its bind clears a call's result after it; the later default holds a call of its own.
  "a default bound past a call, a later one holding a call": main(
    `function g { return 1 }\nfunction f(x = [g(), t.pause()].length, y = [g()].length) {\n  say "f \${x} \${y}", instant\n}\n${near()}f()${END}`,
    [...nearLines(), ...dispatched([["f", "f()"]]), ...says("f 2 1"), ...after()],
  ),
  "a default, the block due first": {
    ...main(
      `function f(x = [t.pause()].length, y = 2) {\n  say "f \${x} \${y}", instant\n}\n${near(true, 4)}f()${END}`,
      [...FIRST, PAUSED, ...says("f 1 2"), ...after(11, false)],
    ),
    plainly: true,
  },
  "a default in a block, a parked action below": main(
    `function f(x = [t.pause()].length) {\n  say "f \${x}", instant\n}\n${parked("f()")}`,
    parkedLines("f 1"),
  ),
  "a default whose expression fails after its event": main(
    `function f(x = [t.pause(), [1][3]].length) {\n  say "f \${x}", instant\n}\n${near()}f()\nexit`,
    [...nearLines(), FINISHED, fault("TSR025", "key", "[1][«3»]]"), F],
    true,
  ),
  "an if true": rooted(`${near()}if t.pause() == null {\n  say "yes", instant\n}${END}`, "yes"),
  "an if false, no else": rooted(`${near()}if t.pause() != null {\n  say "yes", instant\n}${END}`),
  "an if false, an else": rooted(
    `${near()}if t.pause() != null {\n  say "yes", instant\n} else {\n  say "no", instant\n}${END}`,
    "no",
  ),
  "an if, its condition prepared by a call": rooted(
    `function g { return 1 }\n${near()}if [g(), t.pause()].length == 2 {\n  say "yes", instant\n}${END}`,
    "yes",
  ),
  "an else if true": rooted(
    `${near()}${LINKS} else if t.pause() == null {\n  say "s", instant\n} else {\n  say "other", instant\n}${END}`,
    "s",
  ),
  "an else if false, a last else": rooted(
    `${near()}${LINKS} else if t.pause() != null {\n  say "s", instant\n} else {\n  say "other", instant\n}${END}`,
    "other",
  ),
  "an else if false, no else": rooted(
    `${near()}${LINKS} else if t.pause() != null {\n  say "s", instant\n}${END}`,
  ),
  "a first link false, the next link's place": rooted(
    `${near()}let n = 1\nif t.pause() != null {\n  say "first", instant\n} else if n == 1 {\n  say "one", instant\n}${END}`,
    "one",
  ),
  "an if nested in a way's scope": rooted(
    `${near()}let n = 1\nif n == 1 {\n  let m = 2\n  if t.pause() == null {\n    say "inner \${m}", instant\n  }\n  say "outer \${m}", instant\n}${END}`,
    "inner 2",
    "outer 2",
  ),
  "an if false at the end of a way": rooted(
    `${near()}let n = 1\nif n == 1 {\n  let m = 2\n  if t.pause() != null {\n    say "inner", instant\n  }\n} else {\n  say "else", instant\n}${END}`,
  ),
  "an if in a function": main(
    `function f {\n  if t.pause() == null {\n    say "yes", instant\n  }\n  say "f end", instant\n}\n${near()}f()${END}`,
    [...nearLines(), ...dispatched([["f", "f()"]]), ...says("yes", "f end"), ...after()],
  ),
  "an if, the block due first": {
    ...main(`${near(true, 4)}if t.pause() == null {\n  say "yes", instant\n}${END}`, [
      ...FIRST,
      PAUSED,
      ...says("yes"),
      ...after(11, false),
    ]),
    plainly: true,
  },
  "an if in a block, a parked action below": main(
    parked('if t.pause() == null {\n  say "yes", instant\n}'),
    parkedLines("yes"),
  ),
  "an if whose condition fails after its event": main(
    `${near()}if [t.pause(), [1][3]].length == 2 {\n  say "yes", instant\n}\nexit`,
    [...nearLines(), FINISHED, fault("TSR025", "key", "[1][«3»]]")],
    true,
  ),
  "an if false, the next link calling a waiting function": main(
    `function w: boolean {\n  wait 2 ms\n  return true\n}\n${near()}if t.pause() != null {\n  say "first", instant\n} else if w() {\n  say "waited", instant\n}${END}`,
    [
      ...nearLines(),
      ...dispatched(),
      request(13),
      stack(["w", "w()"]),
      "observe 13",
      completed(13),
      ...says("waited"),
      ...after(13),
    ],
  ),
  "an if false, then exit": main(`${near()}if t.pause() != null {\n  say "yes", instant\n}\nexit`, [
    ...nearLines(),
    ...dispatched(),
    closing(),
    "stack",
  ]),
  "an if false at a label": rooted(
    `${near()}let n = 0\nif t.pause() != null {\n  say "yes", instant\n}\nlabel again\nn += 1\nsay "at \${n}", instant\nif n < 2 {\n  goto again\n}${END}`,
    "at 1",
    "at 2",
  ),
  "a while true, its first test": rooted(
    `${near()}let n = 0\nwhile [t.pause()].length + n < 2 {\n  n += 1\n  say "round \${n}", instant\n}${END}`,
    "round 1",
    PAUSED,
  ),
  "a while false, its first test": rooted(
    `${near()}let n = 5\nwhile [t.pause()].length + n < 2 {\n  n += 1\n}${END}`,
  ),
  "a while true, a later test": main(`${later(3)}${END}`, [
    ...laterLines,
    ...dispatched([], LATER_BLOCK),
    ...says("round 2"),
    PAUSED,
    ...after(),
  ]),
  "a while false, a later test": main(`${later(2)}${END}`, [
    ...laterLines,
    ...dispatched([], LATER_BLOCK),
    ...after(),
  ]),
  "a while with break and continue": rooted(
    `${near()}let n = 0\nwhile [t.pause()].length + n < 9 {\n  n += 1\n  if n == 2 {\n    continue\n  }\n  if n == 4 {\n    break\n  }\n  say "round \${n}", instant\n}${END}`,
    "round 1",
    PAUSED,
    PAUSED,
    "round 3",
    PAUSED,
  ),
  // A round's record opened at the true way's place: each round's block, due 1 ms after the round starts while it
  // waits 2 ms, says that round's `r`.
  "a while whose round a block shares": main(
    `${near()}let n = 0\nwhile [t.pause()].length + n < 3 {\n  let r = n\n  n += 1\n  timer async 1 ms {\n    say "shared \${r}", instant\n  }\n  wait 2 ms\n}${END}`,
    [
      ...nearLines(),
      ...dispatched(),
      timer(1),
      request(13),
      "stack",
      "observe 13",
      FINISHED,
      ...says("shared 0"),
      completed(13),
      PAUSED,
      timer(1),
      request(15),
      "observe 15",
      FINISHED,
      ...says("shared 1"),
      completed(15),
      PAUSED,
      ...after(15, false),
    ],
  ),
  "a while in a function": main(
    `function f {\n  let n = 0\n  while [t.pause()].length + n < 2 {\n    n += 1\n  }\n  say "f \${n}", instant\n}\n${near()}f()${END}`,
    [...nearLines(), ...dispatched([["f", "f()"]]), PAUSED, ...says("f 1"), ...after()],
  ),
  "a while nested in a while": rooted(
    `${near()}let n = 0\nwhile n < 2 {\n  n += 1\n  let m = 0\n  while [t.pause()].length + m < 2 {\n    m += 1\n    say "inner \${n} \${m}", instant\n  }\n}${END}`,
    "inner 1 1",
    PAUSED,
    PAUSED,
    "inner 2 1",
    PAUSED,
  ),
  "a while false, then a file call": {
    files: {
      "main.tease": `${near()}let n = 5\nwhile [t.pause()].length + n < 2 {\n  n += 1\n}\ncall script("other.tease")${END}`,
      "other.tease": 'say "other", instant\nwait 2 ms\nend',
    },
    lines: [
      ...nearLines(),
      ...dispatched(),
      ...says("other"),
      request(13),
      stack(fileCall('call script("other.tease")')),
      "observe 13",
      completed(13),
      ...after(13),
    ],
  },
  "a while whose test fails after its event": main(
    `${near()}let n = 0\nwhile [t.pause(), [1][3]].length + n < 2 {\n  n += 1\n}\nexit`,
    [...nearLines(), FINISHED, fault("TSR025", "key", "[1][«3»]]")],
    true,
  ),
};

test("a block a default's last bind or an if's or while's test makes due starts where the bind or the chosen way leads, plainly, restored and forked, in both forms", async () => {
  await playsAsStated(HEADS);
});

const YES = "function yes: boolean {\n  return true\n}\n";
/**
 * An `and` or `or` that calls on its left and pauses a timer on its right (#7984). The right side's store ends the body
 * it stands in, which holds no other place, so the block starts where the statement goes on: before the statement's own
 * rest, a `while`'s test after its head, a default's bind. The head runs again only in the next round.
 */
const RIGHT_SIDES: Readonly<Record<string, Transition>> = {
  "an and, a line before and after it": rooted(
    `${YES}${near()}let n = 1\nlet r = yes() and t.pause() == null\nn += 1\nsay "\${r} \${n}", instant${END}`,
    "true 2",
  ),
  "an or's false way in an if, nested in an and": rooted(
    `${YES}${near()}if yes() and (not yes() or t.pause() != null) {\n  say "yes", instant\n} else {\n  say "no", instant\n}${END}`,
    "no",
  ),
  "a while's head": rooted(
    `${YES}${near()}let n = 0\nwhile yes() and [t.pause()].length + n < 2 {\n  n += 1\n  say "round \${n}", instant\n}${END}`,
    "round 1",
    PAUSED,
  ),
  "a default, a later one absent": main(
    `${YES}function f(x = yes() and t.pause() == null, y = 2) {\n  say "f \${x} \${y}", instant\n}\n${near()}f()${END}`,
    [...nearLines(), ...dispatched([["f", "f()"]]), ...says("f true 2"), ...after()],
  ),
};

test("a block the right side of an and or an or makes due after a call on its left starts where the statement goes on, plainly, restored and forked, in both forms (#7984)", async () => {
  await playsAsStated(RIGHT_SIDES);
});

const ROUND = '{\n  say "round", instant\n}';
const W = 'function w {\n  wait 2 ms\n  say "w", instant\n}\n';
const OTHER = { "other.tease": 'say "other", instant\nwait 2 ms\nend' };
const LABEL = 'label again\nn += 1\nsay "at ${n}", instant\nif n < 2 {\n  goto again\n}';
/**
 * The block is set up in the outer loop's first round and keeps that round's `r`; the inner loop's head `inner`, entered
 * again in the second round, queues it. The inner round shares `q` with a block of its own.
 */
const again = (outer: string, inner: string) =>
  `let t = timer async 1 s\nlet n = 0\n${outer} {\n  n += 1\n  let r = n\n  ${inner} {\n    let q = r\n    timer async 1 ms {\n      say "q \${q}", instant\n    }\n    wait 2 ms\n  }\n  if n == 1 {\n    timer async 5 ms {\n      t.stop()\n      t = timer(duration: 5 ms, async: true, persist: true) {\n        say "dispatch \${r}", instant\n        wait 1 ms\n      }\n    }\n    wait 10 ms\n  }\n}`;
/**
 * `again()`'s lines: the first round's inner round, its block due at 1 ms; the block made at 2 ms replaces `t`, due at
 * 12 ms with the wait; the second round's head ends `t`'s round, and its block runs with the first round's `r`.
 */
const againLines: readonly Expected[] = [
  timer(1000),
  timer(1),
  request(2),
  "observe 2",
  FINISHED,
  ...says("q 1"),
  completed(2),
  timer(5),
  request(12),
  "observe 12",
  FINISHED,
  STOPPED,
  timer(5, true),
  completed(12),
  FINISHED,
  ...says("dispatch 1"),
  request(13),
  stack([
    "timer expiry",
    '{\n        say "dispatch ${r}", instant\n        wait 1 ms\n      }',
    "timer",
  ]),
  "observe 13",
  completed(13),
  timer(1),
  request(15),
  "stack",
  "observe 15",
  FINISHED,
  ...says("q 2"),
  completed(15),
  ...after(15, false),
];
/** In the round of a `repeat 2`, after its say: a place past `head`'s loop is the enclosing loop's `continue`. */
const enclosed = (head: string) =>
  `${near()}let n = 0\nrepeat 2 {\n  n += 1\n  say "outer \${n}", instant\n  ${head} {\n    say "wrong", instant\n  }\n}${END}`;
const enclosedLines: readonly Expected[] = [
  ...nearLines(),
  ...says("outer 1"),
  ...dispatched(),
  ...says("outer 2"),
  PAUSED,
  ...after(),
];
/** After `setup`, a block that runs `change`, then waits, really queued at the head as `near()`'s is. */
const changing = (setup: string, change: string) =>
  `${setup}\nlet t = timer async 1 s\ntimer async 5 ms {\n  t.stop()\n  t = timer(duration: 5 ms, async: true, persist: true) {\n    say "dispatch", instant\n${indent(change, 2)}\n    wait 1 ms\n  }\n}\nwait 10 ms\n`;
const changed = (change: string) =>
  [
    "timer expiry",
    `{\n    say "dispatch", instant\n${indent(change, 2)}\n    wait 1 ms\n  }`,
    "timer",
  ] as const;
/**
 * `head`'s loop, which takes no round, then each of the four roles that may share its false way's place: a call, an exit,
 * a file call, a label.
 */
const shared = (head: string): Readonly<Record<string, Transition>> => ({
  "then a call": main(`${W}${near()}${head} ${ROUND}\nw()${END}`, [
    ...nearLines(),
    ...dispatched(),
    request(13),
    stack(["w", "w()"]),
    "observe 13",
    completed(13),
    ...says("w"),
    ...after(13),
  ]),
  "then exit": main(`${near()}${head} ${ROUND}\nexit`, [
    ...nearLines(),
    ...dispatched(),
    closing(),
    "stack",
  ]),
  "then a file call": {
    files: {
      "main.tease": `${near()}${head} ${ROUND}\ncall script("other.tease")${END}`,
      ...OTHER,
    },
    lines: [
      ...nearLines(),
      ...dispatched(),
      ...says("other"),
      request(13),
      stack(fileCall('call script("other.tease")')),
      "observe 13",
      completed(13),
      ...after(13),
    ],
  },
  "at a label": rooted(`${near()}let n = 0\n${head} ${ROUND}\n${LABEL}${END}`, "at 1", "at 2"),
});
const EMPTY = "for x in [[], [t.pause()]][0]";

// Where the block starts (#3718's pre-research): after a `repeat`'s or `for`'s head with the round taken (its count
// lowered, or its position moved and its variables bound, its record opened), or past the loop when no round is left;
// the count and the source are evaluated once, as the loop starts, and a `for` visits its source as it was then
// (V30 §23); `a..b` excludes `b` (V30 §6); one block at a time, after a running one (V30 §27).
const LOOPS: Readonly<Record<string, Transition>> = {
  "a repeat, its first round": rooted(
    `${near()}let n = 0\nrepeat [t.pause()].length + 1 {\n  n += 1\n  say "round \${n}", instant\n}${END}`,
    "round 1",
    "round 2",
  ),
  "a repeat, its count 0": rooted(`${near()}repeat [t.pause()].length - 1 ${ROUND}${END}`),
  "a repeat, its last round": rooted(`${near()}repeat [t.pause()].length ${ROUND}${END}`, "round"),
  "a repeat with break and continue": rooted(
    `${near()}let n = 0\nrepeat [t.pause()].length + 8 {\n  n += 1\n  if n == 2 {\n    continue\n  }\n  if n == 4 {\n    break\n  }\n  say "round \${n}", instant\n}${END}`,
    "round 1",
    "round 3",
  ),
  "a repeat whose round a block shares": main(
    `${near()}let n = 0\nrepeat [t.pause()].length + 1 {\n  let r = n\n  n += 1\n  timer async 1 ms {\n    say "shared \${r}", instant\n  }\n  wait 2 ms\n}${END}`,
    [
      ...nearLines(),
      ...dispatched(),
      timer(1),
      request(13),
      "stack",
      "observe 13",
      FINISHED,
      ...says("shared 0"),
      completed(13),
      timer(1),
      request(15),
      "observe 15",
      FINISHED,
      ...says("shared 1"),
      completed(15),
      ...after(15, false),
    ],
  ),
  "a repeat in a function": main(
    `function f {\n  let n = 0\n  repeat [t.pause()].length + 1 {\n    n += 1\n  }\n  say "f \${n}", instant\n}\n${near()}f()${END}`,
    [...nearLines(), ...dispatched([["f", "f()"]]), ...says("f 2"), ...after()],
  ),
  "a repeat nested in a repeat": rooted(
    `${near()}let n = 0\nrepeat 2 {\n  n += 1\n  let m = 0\n  repeat [t.pause()].length {\n    m += 1\n    say "inner \${n} \${m}", instant\n  }\n}${END}`,
    "inner 1 1",
    PAUSED,
    "inner 2 1",
  ),
  "a repeat entered again, its block of the round before": main(
    `${again("repeat 2", "repeat [t.pause()].length")}${END}`,
    againLines,
  ),
  "a repeat with a parked action below": main(
    parked(`repeat [t.pause()].length ${ROUND}`),
    parkedLines("round"),
  ),
  "a repeat, the block first": {
    ...main(`${near(true, 4)}repeat [t.pause()].length ${ROUND}${END}`, [
      ...FIRST,
      PAUSED,
      ...says("round"),
      ...after(11, false),
    ]),
    plainly: true,
  },
  "a repeat's count fails after its event": main(
    `${near()}repeat [t.pause(), [1][3]].length ${ROUND}\nexit`,
    [...nearLines(), FINISHED, fault("TSR025", "key", "[1][«3»]]")],
    true,
  ),
  "a repeat's count is refused after its event": main(
    `${near()}repeat [t.pause()].length - 2 ${ROUND}\nexit`,
    [...nearLines(), FINISHED, fault("TSR043", "count", "[t.pause()].length - 2")],
    true,
  ),
  "a repeat, its count 0, last in a repeat's round": main(
    enclosed("repeat [t.pause()].length - 1"),
    enclosedLines,
  ),
  ...Object.fromEntries(
    Object.entries(shared("repeat [t.pause()].length - 1")).map(([way, row]) => [
      `a repeat, its count 0, ${way}`,
      row,
    ]),
  ),
  "a for, its first round": rooted(
    `${near()}for x in [t.pause(), 2] {\n  say "x \${x}", instant\n}${END}`,
    "x null",
    "x 2",
  ),
  "a for, its list empty": rooted(`${near()}${EMPTY} ${ROUND}${END}`),
  "a for, its last round": rooted(`${near()}for x in [t.pause()] ${ROUND}${END}`, "round"),
  "a for over a dict": rooted(
    `${near()}for k in dict{ a: [t.pause()].length, b: 2 } {\n  say "k \${k}", instant\n}${END}`,
    "k a",
    "k b",
  ),
  "a for over a dict's keys and values": rooted(
    `${near()}for k, v in dict{ a: [t.pause()].length, b: 2 } {\n  say "\${k} \${v}", instant\n}${END}`,
    "a 1",
    "b 2",
  ),
  "a for over a dict, empty": rooted(
    `${near()}for k, v in [dict{}, dict{ a: [t.pause()].length }][0] ${ROUND}${END}`,
  ),
  "a for over a dict, its last round": rooted(
    `${near()}for k in dict{ a: [t.pause()].length } {\n  say "k \${k}", instant\n}${END}`,
    "k a",
  ),
  "a for over a range": rooted(
    `${near()}for x in (1..=[t.pause()].length + 1) {\n  say "x \${x}", instant\n}${END}`,
    "x 1",
    "x 2",
  ),
  "a for over a range, empty": rooted(`${near()}for x in (1..[t.pause()].length) ${ROUND}${END}`),
  "a for over a set": rooted(
    `${near()}for x in set[[t.pause()].length, 2] {\n  say "x \${x}", instant\n}${END}`,
    "x 1",
    "x 2",
  ),
  "a for whose list the block changes": main(
    `${changing("let items = [1, 2]", "items.add(9)")}for x in [items][[t.pause()].length - 1] {\n  say "x \${x} of \${items.length}", instant\n}${END}`,
    [
      ...nearLines(),
      ...dispatched([], changed("items.add(9)")),
      ...says("x 1 of 3", "x 2 of 3"),
      ...after(),
    ],
  ),
  "a for whose dict the block changes": main(
    `${changing("let d = dict{ a: 1 }", 'd["a"] = 5\nd["b"] = 2')}for k, v in [d][[t.pause()].length - 1] {\n  say "\${k} \${v} of \${d.length}", instant\n}${END}`,
    [
      ...nearLines(),
      ...dispatched([], changed('d["a"] = 5\nd["b"] = 2')),
      ...says("a 1 of 2"),
      ...after(),
    ],
  ),
  "a for with break and continue": rooted(
    `${near()}for x in [[t.pause()].length, 2, 3, 4, 5] {\n  if x == 2 {\n    continue\n  }\n  if x == 4 {\n    break\n  }\n  say "x \${x}", instant\n}${END}`,
    "x 1",
    "x 3",
  ),
  "a for whose round a block shares": main(
    `${near()}for x in [[t.pause()].length, 2] {\n  timer async 1 ms {\n    say "shared \${x}", instant\n  }\n  wait 2 ms\n}${END}`,
    [
      ...nearLines(),
      ...dispatched(),
      timer(1),
      request(13),
      "stack",
      "observe 13",
      FINISHED,
      ...says("shared 1"),
      completed(13),
      timer(1),
      request(15),
      "observe 15",
      FINISHED,
      ...says("shared 2"),
      completed(15),
      ...after(15, false),
    ],
  ),
  "a for in a function": main(
    `function f {\n  let n = 0\n  for x in [[t.pause()].length, 2] {\n    n += x\n  }\n  say "f \${n}", instant\n}\n${near()}f()${END}`,
    [...nearLines(), ...dispatched([["f", "f()"]]), ...says("f 3"), ...after()],
  ),
  "a for nested in a for": rooted(
    `${near()}for x in [1, 2] {\n  for y in [[t.pause()].length, 5] {\n    say "\${x} \${y}", instant\n  }\n}${END}`,
    "1 1",
    "1 5",
    PAUSED,
    "2 1",
    "2 5",
  ),
  "a repeat in a for, then a for in a repeat": rooted(
    `${near()}for x in [1, 2] {\n  repeat [t.pause()].length {\n    say "x \${x}", instant\n  }\n}\nrepeat 1 {\n  for y in [t.pause()] {\n    say "y \${y}", instant\n  }\n}${END}`,
    "x 1",
    pausedAt("repeat [«t.pause()»]"),
    "x 2",
    pausedAt("for y in [«t.pause()»]"),
    "y null",
  ),
  "a for entered again, its block of the round before": main(
    `${again("for x in [1, 2]", "for z in [t.pause()]")}${END}`,
    againLines,
  ),
  "a for with a parked action below": main(
    parked(`for x in [t.pause()] ${ROUND}`),
    parkedLines("round"),
  ),
  "a for, the block first": {
    ...main(`${near(true, 4)}for x in [t.pause()] ${ROUND}${END}`, [
      ...FIRST,
      PAUSED,
      ...says("round"),
      ...after(11, false),
    ]),
    plainly: true,
  },
  "a for's source fails after its event": main(
    `${near()}for x in [t.pause(), [1][3]] ${ROUND}\nexit`,
    [...nearLines(), FINISHED, fault("TSR025", "key", "[1][«3»]]")],
    true,
  ),
  "a for, empty, last in a repeat's round": main(enclosed(EMPTY), enclosedLines),
  ...Object.fromEntries(
    Object.entries(shared(EMPTY)).map(([way, row]) => [`a for, empty, ${way}`, row]),
  ),
};

test("a block a repeat's or a for's head makes due starts in the round it takes or past the loop, plainly, restored and forked, in both forms", async () => {
  await playsAsStated(LOOPS);
});

test("a block due when a capture settles runs at the boundary after its consumer, and a capture in a block plays as its lines say", async () => {
  // The row completes the photo itself right after `observe 5`, as `test-photo-1` (`PlayHost` admits the capture): the
  // block due at 1 ms runs at the boundary after the capture's consumer, before the say (V30 §27); the camera hides on
  // `exit` (V30 §22).
  const boundary =
    'function f {\n  let n = 0\n  timer async 1 ms {\n    n += 1\n    say "block ${n}", instant\n  }\n  let photo = takePhoto()\n  say "photo ${photo} ${n}", instant\n  wait 10 ms\n  say "after ${n}", instant\n}\nshowCamera\nf()\nexit';
  const captured = { kind: "captured", media: { kind: "image", reference: "test-photo-1" } };
  const photo = JSON.stringify(captured);
  assert.equal(
    await wrongRow({
      files: boundary,
      operations: [
        { kind: "run" },
        { kind: "observeTime", nowMs: 5, reports: [] },
        (before) => {
          // EVIDENCE: invariant: `projectRecord`'s state is a projected snapshot, its foreground action the capture.
          const { foregroundAction } = before.at(-1)!.state as {
            foregroundAction: { actionId: number };
          };
          return {
            kind: "completeAction",
            request: {
              actionId: foregroundAction.actionId,
              actionKind: "capture",
              payload: captured,
            },
          };
        },
      ],
      lines: [
        timer(1),
        'request capture capture="photo" tags=null',
        F,
        "camera true window",
        "observe 5",
        FINISHED,
        `complete capture ${photo}`,
        'completed capture completed result="test-photo-1" capture="photo"',
        'files ["test-photo-1"]',
        ...says("block 1", "photo test-photo-1 1"),
        request(15),
        "observe 15",
        completed(15),
        ...says("after 1"),
        closing(),
        "stack",
        "camera false window",
      ],
      ways: ["-"],
    }),
    null,
  );
  // The block's capture, due at 1 ms while `f` waits, is answered at the observed 10 ms: `f`'s wait stood still from 1
  // to 10 ms and ends at 19 ms (V30 §27).
  assert.equal(
    await wrongRow({
      files:
        'function f {\n  let shots = 0\n  timer async 1 ms {\n    let photo = takePhoto()\n    shots += 1\n    say "block ${photo} ${shots}", instant\n  }\n  wait 10 ms\n  say "after ${shots}", instant\n}\nshowCamera\nf()\nexit',
      lines: [
        timer(1),
        request(10),
        F,
        "camera true window",
        "observe 10",
        FINISHED,
        'request capture capture="photo" tags=null',
        stack(
          ["f", "f()"],
          [
            "timer expiry",
            '{\n    let photo = takePhoto()\n    shots += 1\n    say "block ${photo} ${shots}", instant\n  }',
            "timer",
          ],
        ),
        suspended(10, 1),
        `complete capture ${photo}`,
        'completed capture completed result="test-photo-1" capture="photo"',
        'files ["test-photo-1"]',
        ...says("block test-photo-1 1"),
        F,
        "resumed",
        "observe 19",
        completed(19),
        ...says("after 1"),
        closing(),
        "stack",
        "camera false window",
      ],
      ways: WAYS,
    }),
    null,
  );
});
