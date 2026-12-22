import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cell,
  figuresOf,
  framesLate,
  summary,
  threadSplit,
  turnFigures,
  turnsOf,
} from "./phone-turns-measures.mjs";

// A run as the page records it: a choice released at 1000 whose answer's row comes at 1090 inside a long frame that
// renders at 1120 and ends at 1140, its request at 1160 and reply at 1170, the next text's row at 1200 with no long
// frame after it; then the clock's wake-up planned for 3000 runs at 3004 and asks the engine at 3010, and the next text
// comes at 3030. Frames every 16.7 ms but for gaps.
const record = (overrides = {}) => ({
  input: [
    { type: "pointerdown", at: 880 },
    { type: "pointerup", at: 1000 },
    { type: "click", at: 1000 },
  ],
  steps: [
    [990, "mark", 1],
    [1090, "row", "› Selected option: Left"],
    [1160, "engine>", "request selectChoice"],
    [1170, "engine<", "reply 7"],
    [1200, "row", "GGuideRound 1: a side was picked"],
    [1300, "engine>", "request captureKeep"],
    [2500, "waiting", "delay"],
    [3004, "due", 3000],
    [3010, "engine>", "request observeInput"],
    [3016, "engine<", "reply 8"],
    [3030, "row", "GGuideTime is up"],
  ],
  loaf: [
    {
      start: 1010,
      duration: 130,
      render: 1120,
      style: 1125,
      blocking: 80,
      scripts: [["click", 1010, 60, 25]],
    },
  ],
  frames: [
    1000, 1016.7, 1140, 1156.7, 1173.4, 1190.1, 1206.8, 1223.5, 3000, 3016.7, 3033.4, 3050.1,
  ],
  ...overrides,
});
const inputs = [
  { kind: "choice", how: "tap", release: "pointerup", mark: 990, state: { photo: false } },
];

test("frames late count the frames past the first", () => {
  assert.deepEqual([16, 17, 33, 136, null].map(framesLate), [0, 1, 1, 8, null]);
});

test("the turns are the driver's inputs at their release and the clock's wake-ups that ask the engine", () => {
  const turns = turnsOf(record(), inputs);
  assert.deepEqual(
    turns.map(({ kind, how, release, end }) => ({ kind, how, release, end })),
    [
      { kind: "choice", how: "tap", release: 1000, end: 5000 },
      { kind: "delay", how: "due", release: 3000, end: 7000 },
    ],
  );
});

test("a wake-up while a question is open is named by it", () => {
  const open = record({
    steps: record().steps.map((step) =>
      step[1] === "waiting" ? [step[0], "asked", "button"] : step,
    ),
  });
  assert.equal(turnsOf(open, inputs)[1].kind, "clock, button open");
});

test("a wake-up that asks nothing of the engine, and an input the page did not see, start no turn", () => {
  const quiet = record({ steps: record().steps.filter(([t]) => t !== 3010), input: [] });
  assert.deepEqual(turnsOf(quiet, inputs), []);
});

test("an input turn's figures run from its release, its stages along the next text's path", () => {
  const [choice] = turnsOf(record(), inputs);
  const figures = turnFigures(record(), choice);
  assert.deepEqual(
    {
      request: figures.request,
      engine: figures.engine,
      answerDrawn: figures.answerDrawn,
      before: figures.before,
      back: figures.back,
      frame: figures.frame,
      effectDrawn: figures.effectDrawn,
      late: figures.late,
      changeDrawn: figures.changeDrawn,
      missed: figures.missed,
      forced: figures.forced,
    },
    {
      request: 160,
      engine: 10,
      answerDrawn: 140,
      before: 160,
      back: 30,
      frame: 23.5,
      effectDrawn: 223.5,
      late: 13,
      changeDrawn: 140,
      // 1016.7 → 1140 misses 6 slots, and 1223.5 → 3000 16 more up to 1500.
      missed: 22,
      forced: 25,
    },
  );
});

test("an input turn's request is its answer, not the clock's tick while media plays", () => {
  const ticking = record({
    steps: [...record().steps, [1100, "engine>", "request observeTime"]].sort(
      (a, b) => a[0] - b[0],
    ),
  });
  assert.equal(turnFigures(ticking, turnsOf(ticking, inputs)[0]).request, 160);
});

test("a clock's turn runs from the planned time, and a photo or audio names the turn by its effect", () => {
  const [, due] = turnsOf(record(), inputs);
  assert.equal(turnFigures(record(), due).effectDrawn, 50.1);
  const photo = record({ steps: [...record().steps, [1180, "src", "photo-b.jpg"]] });
  assert.equal(turnFigures(photo, turnsOf(photo, inputs)[0]).kind, "photo");
  const audio = record({
    steps: [...record().steps, [1185, "play", "tone.wav"], [1250, "playing", "tone.wav"]],
  });
  const figures = turnFigures(audio, turnsOf(audio, inputs)[0]);
  assert.deepEqual([figures.kind, figures.effectDrawn, figures.frame], ["audio start", 250, 65]);
  const repeat = record({
    steps: [
      ...record().steps,
      [1180, "ended", "hum.wav"],
      [1185, "play", "hum.wav"],
      [1250, "playing", "hum.wav"],
    ],
  });
  assert.equal(turnFigures(repeat, turnsOf(repeat, inputs)[0]).kind, "choice");
});

// A second-version record: rows carry their index, the clock's wake-ups their own note.
const second = (steps) =>
  record({
    steps: [[0, "record", 2], [500, "row", "GGuideType a word", 2], ...steps].sort(
      (a, b) => a[0] - b[0],
    ),
  });

test("a typed answer and a row mounted again are not the next script row, and the reply is the request's own", () => {
  const run = second([
    [1060, "row", "seven", 3],
    [1100, "row", "GGuideType a word", 2],
    [1160, "engine>", "request submitComposer 9"],
    [1165, "engine<", "save 8"],
    [1170, "engine<", "reply 9"],
    [1200, "row", "GGuideThe word arrived", 4],
  ]);
  const figures = turnFigures(
    run,
    turnsOf(run, [{ ...inputs[0], kind: "text", answer: "seven" }])[0],
  );
  assert.deepEqual([figures.answerRow, figures.nextRow, figures.engine], [60, 200, 10]);
});

test("a choice's answer row is the one the page noted with its marker, not one whose text holds a marker (#6980)", () => {
  const run = second([
    [1060, "row", "Selected option: › Left", 3, true],
    [1100, "row", "› Right", 4, false],
    [1160, "engine>", "request selectChoice 9"],
    [1170, "engine<", "reply 9"],
  ]);
  const figures = turnFigures(run, turnsOf(run, inputs)[0]);
  assert.deepEqual([figures.answerRow, figures.nextRow], [60, 100]);
});

test("a turn hidden for part of its time carries the page's states from its release to its effect drawn", () => {
  const notes = [
    [0, "visibility", "visible"],
    [1050, "visibility", "hidden"],
    [1100, "visibility", "visible"],
    [1150, "visibility", "visible"],
    [2000, "visibility", "hidden"],
  ];
  const run = second([
    ...notes,
    [1160, "engine>", "request selectChoice 9"],
    [1170, "engine<", "reply 9"],
    [1200, "row", "GGuideRound 1: a side was picked", 4],
  ]);
  assert.deepEqual(
    [
      turnFigures(run, turnsOf(run, inputs)[0]).visibility,
      turnFigures(second([]), turnsOf(second([]), inputs)[0]).visibility,
    ],
    ["visible→hidden→visible", "unknown"],
  );
});

test("each request belongs to one turn: the latest wake-up before it, none for an input's", () => {
  const run = second([
    [1150, "wake", 1140],
    [1160, "engine>", "request observeInput 9"],
    [2990, "wake", 2950],
    [3004, "wake", 3000],
    [3010, "engine>", "request observeTime 10"],
  ]);
  const turns = turnsOf(run, inputs);
  assert.deepEqual(
    turns.map(({ how, release }) => [how, release]),
    [
      ["tap", 1000],
      ["due", 3000],
    ],
  );
});

test("an effect is charged once: to the input turn, else to the clock turn whose reply came last", () => {
  const steps = second([
    [1150, "wake", 1145],
    [1155, "engine>", "request observeTime 8"],
    [1158, "engine<", "reply 8"],
    [1160, "engine>", "request selectChoice 9"],
    [1170, "engine<", "reply 9"],
    [1175, "row", "› Selected option: Left", 3],
    [1180, "wake", 1178],
    [1181, "engine>", "request observeTime 10"],
    [1183, "engine<", "reply 10"],
    [1200, "row", "GGuideRound 1: a side was picked", 4],
  ]);
  // A script after the last tick's release: a turn that loses the effect keeps no forced time, effect or answer.
  const run = {
    ...steps,
    loaf: [
      ...steps.loaf,
      {
        ...steps.loaf[0],
        start: 1185,
        render: 1195,
        duration: 15,
        scripts: [["timer", 1190, 3, 7]],
      },
    ],
  };
  const all = figuresOf(run, turnsOf(run, inputs));
  const charged = all.filter((f) => f.effectDrawn !== null);
  assert.deepEqual(
    charged.map((f) => f.kind),
    ["choice"],
  );
  assert.deepEqual(
    all.filter((f) => f.effectDrawn === null).map((f) => [f.forced, f.effectAt, f.answerRow]),
    [
      [0, null, null],
      [0, null, null],
    ],
  );
  // A clock turn overlapping a typed answer: the typed row is an answer for it too, so both reach the same next row.
  const typed = second([
    [1150, "wake", 1145],
    [1152, "engine>", "request observeTime 8"],
    [1154, "engine<", "reply 8"],
    [1156, "row", "seven", 3],
    [1160, "engine>", "request submitComposer 9"],
    [1170, "engine<", "reply 9"],
    [1200, "row", "GGuideThe word arrived", 4],
  ]);
  assert.deepEqual(
    figuresOf(typed, turnsOf(typed, [{ ...inputs[0], kind: "text", answer: "seven" }]))
      .filter((f) => f.effectDrawn !== null)
      .map((f) => [f.kind, f.nextRow]),
    [["text", 200]],
  );
  const ticks = second([
    [0, "visibility", "visible"],
    [2990, "wake", 2985],
    [2991, "engine>", "request observeTime 8"],
    [2993, "engine<", "reply 8"],
    [3004, "wake", 3000],
    [3010, "engine>", "request observeTime 10"],
    [3016, "engine<", "reply 10"],
    [3030, "row", "GGuideTime is up", 5],
    [3200, "visibility", "hidden"],
  ]);
  // The tick that loses the row has no effect, so its state runs to its end and sees the page hidden.
  assert.deepEqual(
    figuresOf(ticks, turnsOf(ticks, [])).map((f) => [f.effectDrawn, f.visibility]),
    [
      [null, "visible→hidden"],
      [50.1, "visible"],
    ],
  );
});

test("an input turn that observes before it answers owns both requests and ends its engine stage at the answer's reply", () => {
  const run = second([
    [1100, "engine>", "request observeInput 8"],
    [1104, "engine<", "reply 8"],
    [1115, "wake", 1115],
    [1116, "engine>", "request selectChoice 9"],
    [1150, "engine<", "reply 9"],
    [1200, "row", "GGuideRound 1: a side was picked", 4],
  ]);
  const turns = turnsOf(run, inputs);
  assert.deepEqual([turns.length, turnFigures(run, turns[0]).engine], [1, 50]);
});

test("a change drawn by a short frame is not charged to a later long frame", () => {
  const run = record({
    loaf: [{ start: 1180, duration: 90, render: 1250, style: 1255, blocking: 40, scripts: [] }],
    frames: [1000, 1016.7, 1173.4, 1270],
  });
  assert.equal(Math.round(turnFigures(run, turnsOf(run, inputs)[0]).answerDrawn), 190);
});

test("the summary groups figures by key and gives each column's median and range", () => {
  const turns = turnsOf(record(), inputs);
  const table = summary(turns.map((turn) => turnFigures(record(), turn)));
  assert.match(table, /\| choice \(1\) \| 160 \(160–160\) \| 10 \(10–10\) \|/);
  assert.match(table, /\| delay \(1\) \| 10 \(10–10\) \|/);
  assert.equal(cell([1, null, 3]), "2 (1–3) n 2");
});

test("a thread's time goes to the innermost event, style inside script or a message as forced, and gaps as idle", () => {
  const events = [
    { ph: "X", name: "FunctionCall", ts: 0, dur: 10_000 },
    { ph: "X", name: "UpdateLayoutTree", ts: 2_000, dur: 3_000 },
    { ph: "X", name: "Paint", ts: 12_000, dur: 2_000 },
    { ph: "X", name: "Layout", ts: 15_000, dur: 1_000 },
    { ph: "I", name: "Mark", ts: 1_000 },
    { ph: "X", name: "HandlePostMessage", ts: 20_000, dur: 10_000 },
    { ph: "X", name: "UpdateLayoutTree", ts: 22_000, dur: 2_000 },
  ];
  // The message's microtask script shows only in the samples, a sample's step clipped at the message's end; a sample of
  // no script, or inside script, moves nothing.
  const js = [{ functionName: "flush" }];
  const samples = [
    { t: 5_000, step: 1, stack: js },
    { t: 25_000, step: 2, stack: js },
    { t: 27_000, step: 2, stack: [{ functionName: "(program)" }] },
    { t: 29_500, step: 2, stack: js },
  ];
  assert.deepEqual(threadSplit(events, 0, 30_000, samples), {
    script: 9.5,
    "forced style": 5,
    idle: 7,
    paint: 2,
    layout: 1,
    "other HandlePostMessage": 5.5,
  });
});
