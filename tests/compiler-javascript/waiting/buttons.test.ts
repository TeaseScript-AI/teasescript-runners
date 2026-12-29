import assert from "node:assert/strict";
import baseTest from "node:test";

import { closing, type Expected, exit, says, stack } from "../played.js";
import { type Press, type Row, wrongRow } from "./played-rows.js";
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

// Permanent buttons and their blocks (V30 §28, #3049): each row's lines stated before it plays on generated code,
// plainly, restored at each stop and continued on a fork of the restored session, and forked at each stop (#3778).

const WAYS = ["-", "RF", "A"] as const;

/**
 * A press of each of buttons 1 to 4, made at the play's first stop once scene time reaches 0, 2, 25 and 45 ms; the
 * session numbers its buttons from 1 in the order it shows them. A press the session refuses presses nothing.
 */
const PRESSES: readonly Press[] = [0, 2, 25, 45].flatMap((atMs) =>
  [1, 2, 3, 4].map((buttonId) => ({ atMs, buttonId })),
);

const pressed = (text: string) => ["press", `pressed ${JSON.stringify(text)}`];
const refused = (...kinds: readonly string[]) =>
  kinds.flatMap((kind) => ["press", `refused ${kind}`]);
const UNKNOWN = ["unknownButton", "unknownButton", "unknownButton"] as const;
const shownButton = (text: string) => `button ${JSON.stringify(text)} shown`;
const removedButton = (text: string) => `button ${JSON.stringify(text)} removed`;
/** A block's frame on the stack: its button's block of `lines`, from its `{` to its `}`, as `source` indents it. */
function frameOf(source: string, lines: readonly string[]): string {
  const line = source.split("\n").find((each) => each.includes("showPermanentButton"))!;
  const levels = (line.length - line.trimStart().length) / 4;
  return `{\n${indent(lines.join("\n"), levels + 1)}\n${"    ".repeat(levels)}}`;
}

/**
 * The play of an opener's row (V30 §14, §27, §28): a press queues the button's block, which runs at once while no other
 * does and suspends the main path's wait, then continued with the time it had left; a press of another button waits
 * behind a running block, one of a button whose block runs is refused (`busy`). `block` and `creator` hold what the
 * block's runs and the creator's says show, round by round.
 */
function openerLines(
  shape: "call" | "loop" | "block",
  source: string,
  lines: readonly string[],
  call: string,
  block: readonly string[],
  creator: readonly string[],
): Expected[] {
  const button = 'request permanentButton button(text="B")';
  const f = stack(["f", call]);
  const frame = frameOf(source, lines);
  const inBlock = stack(["f", call], ["permanent button", frame, "button"]);
  const blockOnly = stack(["permanent button", frame, "button"]);
  const saysBlock = (index: number) => says(`block ${block[index]!}`);
  const saysCreator = (index: number) => says(`creator ${creator[index]!}`);
  if (shape === "block")
    // The creator is a timer's block, due at 1 ms; it shows the button, waits 20 ms and says, while the main path's
    // `wait 50 ms` stands still: the presses at 0 ms find no button, those at 2 ms its block, idle, at 50 ms.
    return [
      'request timer timer(roundDurationMs=1 display="visible")',
      request(50),
      f,
      ...refused("unknownButton", ...UNKNOWN),
      "observe 50",
      "completed timer finished",
      button,
      request(21),
      completed(21),
      ...saysCreator(0),
      shownButton("B"),
      ...pressed("B"),
      request(51),
      inBlock,
      suspended(70, 50),
      // At 50 ms again, the presses at 25 and 45 ms find the button inactive while its block runs (V30 §28).
      ...refused(...UNKNOWN, "busy", ...UNKNOWN, "busy", ...UNKNOWN),
      "observe 51",
      completed(51),
      ...saysBlock(0),
      f,
      "resumed",
      "observe 71",
      completed(71),
      request(171),
      "stack",
      "observe 171",
      completed(171),
      closing(),
      removedButton("B"),
    ];
  // The first round: the button's block, pressed at 0 ms, runs between 0 and 1 ms; the creator's `wait 20 ms` ends 1
  // ms later, at 21 ms.
  const first: Expected[] = [
    button,
    request(20),
    f,
    shownButton("B"),
    ...pressed("B"),
    request(1),
    inBlock,
    suspended(20, 0),
    ...refused(...UNKNOWN),
    "observe 1",
    completed(1),
    ...saysBlock(0),
    f,
    "resumed",
    "observe 21",
    completed(21),
    ...saysCreator(0),
  ];
  // After the play: every permanent button disappears on `exit` (V30 §28), and the presses left find none.
  if (shape === "call")
    return [
      ...first,
      request(121),
      "stack",
      ...pressed("B"),
      request(22),
      blockOnly,
      suspended(121, 21),
      ...refused(...UNKNOWN),
      "observe 22",
      completed(22),
      ...saysBlock(1),
      "stack",
      "resumed",
      "observe 122",
      completed(122),
      closing(),
      removedButton("B"),
      ...refused("removedButton", ...UNKNOWN, "removedButton", ...UNKNOWN),
    ];
  // Two rounds, each its own button: a press of the first round's button runs its block with that round's `x`, the
  // second round's waits behind it (`block` holds the first round's runs, then the second's).
  const both = (at: number, runs: readonly [number, number]): Expected[] => [
    ...pressed("B"),
    request(at + 1),
    at === 21 ? inBlock : blockOnly,
    suspended(at === 21 ? 41 : at + 100, at),
    ...pressed("B"),
    ...refused("unknownButton", "unknownButton"),
    `observe ${at + 1}`,
    completed(at + 1),
    ...saysBlock(runs[0]),
    request(at + 2),
    suspended(at === 21 ? 42 : at + 101, at + 1),
    `observe ${at + 2}`,
    completed(at + 2),
    ...saysBlock(runs[1]),
    at === 21 ? f : "stack",
    "resumed",
  ];
  return [
    ...first,
    button,
    request(41),
    shownButton("B"),
    ...both(21, [1, 4]),
    "observe 43",
    completed(43),
    ...saysCreator(1),
    request(143),
    "stack",
    ...both(43, [2, 5]),
    ...both(45, [3, 6]),
    "observe 147",
    completed(147),
    closing(),
    removedButton("B"),
    removedButton("B"),
  ];
}

/**
 * The values an opener's row says: each run of the block applies `use` to the round's `x`, the creator's own write
 * came first, and the creator says what the block left (V30 §14: one variable, not a copy), but in a block opener,
 * whose creator says before its button is pressed.
 */
function openerValues(
  shape: "call" | "loop" | "block",
  rounds: readonly Shared[],
  use: (x: Shared) => Shared,
  both: boolean,
): { block: string[]; creator: string[] } {
  const start = rounds.map((x) => (both ? creatorWrite(x)[1] : x));
  if (shape === "block") return { block: [shown(use(start[0]!))], creator: [shown(start[0]!)] };
  // The block runs of each round: twice in a function's region, four and three times in the loop's rounds.
  const runs = (x: Shared, times: number): Shared[] => {
    const values: Shared[] = [];
    for (let at = 0, value = x; at < times; at += 1) values.push((value = use(value)));
    return values;
  };
  if (shape === "call") {
    const [one, two] = runs(start[0]!, 2);
    return { block: [one!, two!].map(shown), creator: [shown(one!)] };
  }
  const first = runs(start[0]!, 4);
  const second = runs(start[1]!, 3);
  return { block: [...first, ...second].map(shown), creator: [first[0]!, second[0]!].map(shown) };
}

/** The opener row whose says keep `${x}`, which selects one element of the list (V30 §16, "Lists in text"). */
const DRAWN = "parameter read button";

test("every opener of a shared record by every use a pressed button's block makes of it plays as its lines say", async () => {
  const wrong: string[] = [];
  for (const [opener, { head, call, wrap, rounds, shape }] of Object.entries(OPENERS)) {
    const list = typeof rounds[0] !== "number";
    for (const [use, [statement, after]] of Object.entries(list ? LIST_USES : NUMBER_USES))
      for (const both of [false, true]) {
        const name = `${opener} ${use} button${both ? " both" : ""}`;
        const drawn = name === DRAWN;
        const say = drawn ? "${x}" : shownIn(rounds[0]!);
        const block = [statement, "wait 1 ms", `say "block ${say}", instant`].filter(Boolean);
        const body = [
          `showPermanentButton "B" {\n${indent(block.join("\n"))}\n}`,
          ...(both ? [creatorWrite(rounds[0]!)[0]] : []),
          "wait 20 ms",
          `say "creator ${say}", instant`,
        ].join("\n");
        const source = `${head} {\n${indent(wrap(body))}\n}\n${call}\nwait 100 ms\nexit`;
        // RECORDED: which element seed 7's three draws select of `[1, 2]`, the first, the first and the second: no
        // document says which element a draw gives; one draw per say (V30 §16).
        const values = drawn
          ? { block: ["1", "2"], creator: ["1"] }
          : openerValues(shape, rounds, after, both);
        const row: Row = {
          files: source,
          presses: PRESSES,
          lines: openerLines(shape, source, block, call, values.block, values.creator),
          ...(drawn ? { draws: 3 } : {}),
          ways: WAYS,
        };
        const message = await wrongRow(row);
        if (message !== null) wrong.push(`${name}: ${message}`);
      }
  }
  assert.deepEqual(wrong, []);
});

/** Each row's source, the button IDs pressed in that order starting at its first stop, and its lines. */
const ROWS: Readonly<
  Record<string, readonly [source: string, presses: readonly number[], lines: readonly Expected[]]>
> = {
  // A's block removes B while B's click waits behind it, which the removal cancels (V30 §28).
  "a queued press of a removed button": [
    'let b = showPermanentButton "B" {\n  say "B ran", instant\n}\nlet a = showPermanentButton "A" {\n  say "A start", instant\n  wait 1 s\n  b.remove()\n  say "A end", instant\n}\nwait 4 s',
    [2, 1],
    [
      'request permanentButton button(text="B")',
      'request permanentButton button(text="A")',
      request(4000),
      shownButton("B"),
      shownButton("A"),
      ...pressed("A"),
      ...says("A start"),
      request(1000),
      stack([
        "permanent button",
        '{\n  say "A start", instant\n  wait 1 s\n  b.remove()\n  say "A end", instant\n}',
        "button",
      ]),
      suspended(4000, 0),
      ...pressed("B"),
      "observe 1000",
      completed(1000),
      "completed permanentButton removed",
      ...says("A end"),
      "stack",
      "resumed",
      removedButton("B"),
      "observe 5000",
      completed(5000),
      closing(),
      removedButton("A"),
    ],
  ],
  // The block's `exit` halts the session; the interrupted wait is discarded (V30 §27, "Expiry blocks").
  "an exit in a button's block": [
    'showPermanentButton "Quit" {\n  say "bye", instant\n  exit\n}\nwait 5 s\nsay "not reached", instant',
    [1],
    [
      'request permanentButton button(text="Quit")',
      request(5000),
      shownButton("Quit"),
      ...pressed("Quit"),
      ...says("bye"),
      exit("instant\n  «exit»"),
      removedButton("Quit"),
    ],
  ],
  // A removed button cannot be pressed; its running block keeps on (V30 §14, §28).
  "a button that removes itself": [
    'let b = showPermanentButton "Once" {\n  say "once", instant\n  b.remove()\n  wait 1 ms\n  say "after", instant\n}\nwait 1 s',
    [1, 1],
    [
      'request permanentButton button(text="Once")',
      request(1000),
      shownButton("Once"),
      ...pressed("Once"),
      ...says("once"),
      "completed permanentButton removed",
      request(1),
      stack([
        "permanent button",
        '{\n  say "once", instant\n  b.remove()\n  wait 1 ms\n  say "after", instant\n}',
        "button",
      ]),
      suspended(1000, 0),
      removedButton("Once"),
      ...refused("removedButton"),
      "observe 1",
      completed(1),
      ...says("after"),
      "stack",
      "resumed",
      "observe 1001",
      completed(1001),
      closing(),
    ],
  ],
  // The timer's block, due at 1 ms, waits for the button's to end at 2 ms, one block at a time (V30 §27).
  "a button's block starting a timer that shares its variable": [
    'function f {\n  let n = 0\n  showPermanentButton "Add" {\n    timer async 1 ms {\n      n += 1\n    }\n    wait 2 ms\n    say "n ${n}", instant\n  }\n  wait 1 s\n  say "f ${n}", instant\n}\nf()',
    [1],
    [
      'request permanentButton button(text="Add")',
      request(1000),
      stack(["f", "f()"]),
      shownButton("Add"),
      ...pressed("Add"),
      'request timer timer(roundDurationMs=1 display="visible")',
      request(2),
      stack(
        ["f", "f()"],
        [
          "permanent button",
          '{\n    timer async 1 ms {\n      n += 1\n    }\n    wait 2 ms\n    say "n ${n}", instant\n  }',
          "button",
        ],
      ),
      suspended(1000, 0),
      "observe 2",
      "completed timer finished",
      completed(2),
      ...says("n 0"),
      stack(["f", "f()"]),
      "resumed",
      "observe 1002",
      completed(1002),
      ...says("f 1"),
      closing(),
      "stack",
      removedButton("Add"),
    ],
  ],
};

test("a queued press of a removed button, an exit, a self-removal and a timer started in a button's block play as their lines say", async () => {
  const wrong: string[] = [];
  for (const [name, [source, ids, lines]] of Object.entries(ROWS)) {
    const presses = ids.map((buttonId) => ({ atMs: 0, buttonId }));
    const message = await wrongRow({ files: `${source}\nexit`, presses, lines, ways: WAYS });
    if (message !== null) wrong.push(`${name}: ${message}`);
  }
  assert.deepEqual(wrong, []);
});

test("a capture in a pressed button's block plays as its lines say", async () => {
  // The host captures a photo, its first fresh reference (`PlayHost`); the camera, shown in a window, hides on `exit`
  // (V30 §22, "Camera view").
  const source =
    'let seen = 0\nshowPermanentButton "Snap" {\n  let photo = takePhoto()\n  seen += 1\n  say "snap ${photo} ${seen}", instant\n}\nshowCamera\nwait 50 ms\nsay "seen ${seen}", instant\nexit';
  const photo = '{"kind":"captured","media":{"kind":"image","reference":"test-photo-1"}}';
  const lines: Expected[] = [
    'request permanentButton button(text="Snap")',
    request(50),
    "camera true window",
    shownButton("Snap"),
    ...pressed("Snap"),
    'request capture capture="photo" tags=null',
    stack([
      "permanent button",
      '{\n  let photo = takePhoto()\n  seen += 1\n  say "snap ${photo} ${seen}", instant\n}',
      "button",
    ]),
    suspended(50, 0),
    `complete capture ${photo}`,
    'completed capture completed result="test-photo-1" capture="photo"',
    // The photo's reference, session media the session holds (V30 §33, `takePhoto()`).
    'files ["test-photo-1"]',
    ...says("snap test-photo-1 1"),
    "stack",
    "resumed",
    "observe 50",
    completed(50),
    ...says("seen 1"),
    closing(),
    "camera false window",
    removedButton("Snap"),
  ];
  assert.equal(
    await wrongRow({ files: source, presses: [{ atMs: 0, buttonId: 1 }], lines, ways: WAYS }),
    null,
  );
});
