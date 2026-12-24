import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import type {
  Instruction,
  InstructionPlan,
  StartTimerInstruction,
  WaitInstruction,
} from "../../src/plan/model.js";
import { planWaits, type PlanWaits } from "../../src/plan/waits.js";
import { compileValidPlan as plan } from "../helpers/compile-valid-plan.js";
import { canonicalText } from "../helpers/runtime-state-comparison.js";
import { spanIn } from "../helpers/type-core-answer-pairs.js";
import {
  closing,
  exit,
  type Expected,
  type Files,
  says,
  stack,
  waited,
  warning,
} from "../compiler-javascript/played.js";
import { type Row, wrongRow } from "../compiler-javascript/waiting/played-rows.js";
import type { OperationTrace, PlayStep } from "../helpers/expected-play/trace.js";
import { generatedBuild, playStops } from "./generated-stops.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** A compiled project with its waits, and its functions and blocks by name (a block by its creator's kind). */
function analysed(files: Readonly<Record<string, string>>): {
  readonly plan: InstructionPlan;
  readonly waits: PlanWaits;
  readonly marked: (name: string) => boolean;
} {
  const compiled = compileProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { images: [] },
  );
  assert.deepEqual(
    compiled.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  const plan = compiled.plan!;
  const waits = planWaits(plan);
  return {
    plan,
    waits,
    marked: (name) => {
      const found = plan.functions.filter((definition) => definition.name === name);
      assert.equal(found.length, 1, `one function named ${name}`);
      return waits.functionMayWait(found[0]!.id);
    },
  };
}

const main = (source: string): Record<string, string> => ({ "main.tease": source });

function inFunction(plan: InstructionPlan, name: string, kind: Instruction["kind"]): number[] {
  const definition = plan.functions.find((candidate) => candidate.name === name)!;
  const found: number[] = [];
  for (let index = definition.entryInstruction; index < definition.endInstruction; index += 1)
    if (plan.instructions[index]!.kind === kind) found.push(index);
  return found;
}

test("each instruction that can leave the session waiting marks its function; the others do not", () => {
  const cases: readonly (readonly [string, Instruction["kind"], boolean])[] = [
    ["wait 1 s", "wait", true],
    ['let name = askText "Your name?"', "interaction", true],
    ['showButton "Go"', "interaction", true],
    ["let photo = takePhoto()", "capture", true],
    ['let file = fileFromBase64("SGVsbG8=", default: null)', "fileStore", true],
    [
      'let locked = encryptText("x", password: "p", publicKey: false, timeLock: false)',
      "lock",
      true,
    ],
    ['playAudio "sounds/bell.mp3"', "playMedia", true],
    ['say "Read this.", 1.5 s', "say", true],
    ['say "At the reading speed."', "say", true],
    ['say "No pause.", instant', "say", false],
    ['save 4 as "level"', "storageWrite", false],
    ['showImage "images/room.jpg"', "showImage", false],
    ["let beat = timer async hidden 1 s { }", "startTimer", false],
  ];
  for (const [statement, kind, waits] of cases) {
    const {
      plan,
      waits: analysis,
      marked,
    } = analysed(main(`function f {\n  ${statement}\n}\nf()\nexit`));
    const sites = inFunction(plan, "f", kind);
    assert.notEqual(sites.length, 0, `${statement} lowers to ${kind}`);
    assert.deepEqual(
      sites.map((index) => analysis.waitsAt(index)),
      sites.map(() => waits),
      statement,
    );
    assert.equal(marked("f"), waits, statement);
  }
});

test("a call marks its caller exactly when what it calls may wait, through any depth and recursion", () => {
  const { plan, waits, marked } = analysed(
    main(
      [
        "function pause { wait 1 s }",
        "function middle { pause() }",
        "function outer { middle() }",
        "function addUp(n: integer): integer { if n == 0 { return 0 }\n return n + addUp(n - 1) }",
        "function ping(n: integer) { if n > 0 { pong(n - 1) } }",
        "function pong(n: integer) { if n > 0 { ping(n - 1) } else { wait 1 s } }",
        'function quiet { let total = addUp(3)\n say "${total}", instant }',
        "outer()",
        "quiet()",
        "ping(2)",
        "exit",
      ].join("\n"),
    ),
  );
  assert.deepEqual(
    ["pause", "middle", "outer", "addUp", "ping", "pong", "quiet"].map((name) => [
      name,
      marked(name),
    ]),
    [
      ["pause", true],
      ["middle", true],
      ["outer", true],
      ["addUp", false],
      ["ping", true],
      ["pong", true],
      ["quiet", false],
    ],
  );
  assert.deepEqual(
    inFunction(plan, "middle", "callFunction").map((index) => waits.mayWaitAt(index)),
    [true],
  );
  assert.deepEqual(
    inFunction(plan, "quiet", "callFunction").map((index) => waits.mayWaitAt(index)),
    [false],
  );
});

test("a file call marks its caller exactly when the called activation may wait, also through its gotos", () => {
  const { plan, waits, marked } = analysed({
    "main.tease": [
      'function toWaiting { call "rooms/waits.tease" }',
      'function toQuiet { call "rooms/quiet.tease" }',
      'function toPassing { call "rooms/passes.tease" }',
      'function toAny { call "rooms/q*.tease" }',
      "toWaiting()",
      "toQuiet()",
      "toPassing()",
      "toAny()",
      "exit",
    ].join("\n"),
    "rooms/waits.tease": "wait 1 s\nend",
    "rooms/quiet.tease": 'say "Quiet.", instant\nend',
    "rooms/quick.tease": 'say "Quick.", instant\nend',
    // A goto in a function replaces the running activation, so the call stands below the wait it reaches.
    "rooms/passes.tease": 'function leave { goto "rooms/waits.tease" }\nleave()\nend',
  });
  assert.deepEqual(
    ["toWaiting", "toQuiet", "toPassing", "toAny", "leave"].map((name) => [name, marked(name)]),
    [
      ["toWaiting", true],
      ["toQuiet", false],
      ["toPassing", true],
      ["toAny", false],
      // It leaves; it does not wait.
      ["leave", false],
    ],
  );
  const file = (path: string): number =>
    plan.files.findIndex((candidate) => candidate.path === path);
  assert.deepEqual(
    ["rooms/waits.tease", "rooms/quiet.tease", "rooms/passes.tease"].map((path) =>
      waits.fileMayWait(file(path)),
    ),
    [true, false, true],
  );
});

test("a computed file call may reach every file", () => {
  const { marked } = analysed({
    "main.tease": [
      'function toComputed { let next = script("rooms/quiet.tease")\n call (next) }',
      "toComputed()",
      "exit",
    ].join("\n"),
    "rooms/quiet.tease": 'say "Quiet.", instant\nend',
    "rooms/waits.tease": "wait 1 s\nend",
  });
  assert.equal(marked("toComputed"), true);
});

test("a block's waits are its own, and a goto in a block reaching a waiting file marks every activation", () => {
  const { plan, waits, marked } = analysed({
    "main.tease": [
      "function start { let beat = timer async hidden 1 s { wait 1 s } }",
      'function quietStart { let beat = timer async hidden 1 s { say "Beat.", instant } }',
      "start()",
      "quietStart()",
      'call "rooms/quiet.tease"',
      "wait 2 s",
      "exit",
    ].join("\n"),
    "rooms/quiet.tease": [
      'let beat = timer async hidden 1 s { goto "rooms/waits.tease" }',
      'say "Quiet.", instant',
      "end",
    ].join("\n"),
    "rooms/waits.tease": "wait 1 s\nexit",
  });
  assert.deepEqual(
    ["start", "quietStart"].map((name) => [name, marked(name)]),
    [
      ["start", false],
      ["quietStart", false],
    ],
  );
  const blocks = plan.functions.filter((definition) => definition.handler === "timer");
  assert.deepEqual(
    blocks.map((block) => waits.functionMayWait(block.id)),
    [true, false, false],
  );
  const quiet = plan.files.findIndex((file) => file.path === "rooms/quiet.tease");
  assert.equal(waits.fileMayWait(quiet), true);
});

test("an instruction that can make a block due while the script runs marks its function when that block may wait", () => {
  const timerWaits = "let beat = timer async hidden 10 s { wait 1 s }";
  const mediaWaits = 'let music = playAudio async "music.mp3" { finish { wait 1 s } }';
  const cases: readonly (readonly [string, string, Instruction["kind"], boolean])[] = [
    // An async timer whose round may be 0 starts its own block right after it.
    [
      "function f { let t = timer async hidden 0 s { wait 1 s } }\nf()",
      "zero round",
      "startTimer",
      true,
    ],
    [
      "function f(d) { let t = timer(duration: d, async: true) { wait 1 s } }\nf(2 s)",
      "computed round",
      "startTimer",
      true,
    ],
    [
      'function f { let t = timer async hidden 0 s { say "Beat.", instant } }\nf()',
      "block that cannot wait",
      "startTimer",
      false,
    ],
    // A store into `remaining` or `position` may start any timer or media block.
    [
      `${timerWaits}\nfunction f(h) { h.remaining = 0 s }\nf(beat)`,
      "remaining, timer block",
      "assign",
      true,
    ],
    [
      `${mediaWaits}\nfunction f(h) { h.position = 10 s }\nf(music)`,
      "position, media block",
      "assign",
      true,
    ],
    [
      "let beat = timer async hidden 10 s { }\nfunction f(h) { h.remaining = 0 s }\nf(beat)",
      "remaining, no block waits",
      "assign",
      false,
    ],
    // `pause()` or `resume()` may start any timer or media block: a timer with nothing remaining ends its round, and a
    // media handle first commits the playback already reached, which can make its `finish` block due.
    [`${timerWaits}\nfunction f(h) { h.pause() }\nf(beat)`, "pause, timer block", "evaluate", true],
    [
      `${mediaWaits}\nfunction f(h) { h.resume() }\nf(music)`,
      "resume, only a media block",
      "evaluate",
      true,
    ],
    [
      'let music = playAudio async "music.mp3" { finish { say "done", instant } }\nfunction f(h) { h.resume() }\nf(music)',
      "resume, only a media block that cannot wait",
      "evaluate",
      false,
    ],
  ];
  for (const [source, name, kind, expected] of cases) {
    const { plan, waits, marked } = analysed(main(`${source}\nwait 2 s\nexit`));
    const sites = inFunction(plan, "f", kind);
    assert.notEqual(sites.length, 0, name);
    assert.deepEqual(
      sites.map((index) => waits.mayWaitAt(index)),
      sites.map(() => expected),
      name,
    );
    assert.equal(marked("f"), expected, name);
  }
});

// The plays below run on generated code as they are, restored and forked at every stop, and give their stated lines
// (`wrongRow`): a site left unable to start a block that says or waits starts it at the next wait, which moves its
// lines; a transfer's mark is held by its analysis assertion alone. No play reads a function's, file's or file call's
// mark, so each source is played again and its chain read at every stop (`playStops`): each live part is marked.

const WAYS = ["-", "RF", "A"] as const;

/** An asynchronous timer's request, of `ms` a round; hidden, or visible and persistent. */
const hiddenTimer = (ms: number) => `request timer timer(roundDurationMs=${ms} display="hidden")`;
const persistentTimer = (ms: number) =>
  `request timer timer(persist=true roundDurationMs=${ms} display="visible")`;
const FINISHED = "completed timer finished";

/** A block's frame: a timer's, at its braces' text. */
const timerBlock = (text: string) => ["timer expiry", text, "timer"] as const;

/** The stack of `frames`, each a function (`null`, a file call), the file and text of its call, and its kind. */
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

/**
 * Each function and block frame at every stop of a play of `files` restored at every stop is marked, and so is each file
 * call a called file's root stands above, with that file.
 */
async function liveMarked(files: Readonly<Record<string, string>>): Promise<void> {
  const { plan, build } = await generatedBuild(files);
  const waits = planWaits(plan);
  playStops(plan, build, ({ frames }) => {
    frames.forEach((frame, level) => {
      const at = `${JSON.stringify(files)}: ${JSON.stringify(frame.region)} at ${frame.place}`;
      if (frame.region.kind === "function")
        assert.ok(waits.functionMayWait(frame.region.functionId), at);
      const above = frames[level + 1]?.region;
      if (frame.above === "root" && above?.kind === "root")
        assert.deepEqual(
          [waits.mayWaitAt(frame.place / 2), waits.fileMayWait(above.file)],
          [true, true],
          at,
        );
    });
  });
}

/** `row` played on generated code in each way gives its lines, and each part live at its stops is marked. */
async function playsAsStated(row: Omit<Row, "ways">): Promise<void> {
  assert.equal(await wrongRow({ ...row, ways: WAYS }), null);
  await liveMarked(typeof row.files === "string" ? main(row.files) : row.files);
}

/** b's round, 1 s from 1 s, ends with the main path's 2 s wait, the older action, which settles first (TIME-AND-MEDIA). */
const tied =
  "let b = timer async hidden 100 s { }\nlet a = timer async hidden 1 s { b = timer async hidden 1 s { wait 1 s } }";
/** `tied`'s lines up to the end of the main path's 2 s wait. */
const TIED: readonly Expected[] = [
  hiddenTimer(100_000),
  hiddenTimer(1000),
  ...waited(2000).slice(0, 2),
  FINISHED,
  hiddenTimer(1000),
  waited(2000)[2],
];
const TIED_BLOCK = timerBlock("{ wait 1 s }");

test("a block made due in a call's arguments marks the function the call enters, where the block waits", async () => {
  // At 2 s the main path's delay ends first; then b's round is due, and h.pause() ends it while quiet's arguments are
  // evaluated, so the block starts after quiet's frame is pushed, before quiet runs anything (final review, #2769).
  const files = main(
    [
      tied,
      'function quiet(value) { say "quiet", instant }',
      "function f(h) { quiet(h.pause()) }",
      "wait 2 s",
      "f(b)",
      "exit",
    ].join("\n"),
  );
  const { marked } = analysed(files);
  assert.equal(marked("quiet"), true);
  assert.equal(marked("f"), true);
  // quiet stands below the block's wait although it ran nothing.
  await playsAsStated({
    files,
    lines: [
      ...TIED,
      FINISHED,
      waited(3000)[0],
      stack(["f", "f(b)"], ["quiet", "quiet(h.pause())"], TIED_BLOCK),
      ...waited(3000).slice(1),
      ...says("quiet"),
      closing(),
      "stack",
    ],
  });
});

test("a block made due in a file call's destination marks the activation the call enters, where the block waits", async () => {
  // The destination is evaluated, then the called file's frame is pushed, then the block starts above it (runtime
  // review, #2769).
  const call = 'call (target.pause() otherwise script("quiet.tease"))';
  const files = {
    "main.tease": [
      "let target = timer async hidden 100 s { }",
      "let setup = timer async hidden 500 ms {",
      "  let next = timer async hidden 500 ms { wait 1 s }",
      "  target = next",
      "}",
      `function site { ${call} }`,
      "wait 1 s",
      "site()",
      "exit",
    ].join("\n"),
    "quiet.tease": 'say "quiet", instant\nend',
  };
  const { plan, waits } = analysed(files);
  const quiet = plan.files.findIndex((file) => file.path === "quiet.tease");
  // The entered file and the call site are each marked: the destination starts the block above both.
  const transfer = plan.instructions.findIndex((instruction) => instruction.kind === "transfer");
  assert.deepEqual([waits.fileMayWait(quiet), waits.mayWaitAt(transfer)], [true, true]);
  await playsAsStated({
    files,
    lines: [
      hiddenTimer(100_000),
      hiddenTimer(500),
      ...waited(1000).slice(0, 2),
      FINISHED,
      hiddenTimer(500),
      waited(1000)[2],
      FINISHED,
      waited(2000)[0],
      stack(["site", "site()"], [null, call, "file"], timerBlock("{ wait 1 s }")),
      ...waited(2000).slice(1),
      ...says("quiet"),
      closing(),
      "stack",
    ],
  });
});

test("a computed file call whose destination may start a block marks every activation it may enter", async () => {
  const project = (destination: string) => ({
    // No literal spells a room's path or name; `still` lies outside the caller's folder and before it in file order.
    "main.tease": ['go("rooms/qui" + "et.tease")', 'go("annex/sti" + "ll.tease")', "exit"].join(
      "\n",
    ),
    "rooms/quiet.tease": [
      "global function go(path: string) {",
      "  let target = timer async hidden 100 s { }",
      "  let setup = timer async hidden 500 ms {",
      "    target = timer async hidden 500 ms { wait 1 s }",
      "  }",
      "  wait 1 s",
      `  call (${destination})`,
      "}",
      'say "Quiet.", instant',
      "end",
    ].join("\n"),
    "annex/still.tease": 'say "Still.", instant\nend',
  });
  const roomsOf = (plan: InstructionPlan): number[] =>
    ["rooms/quiet.tease", "annex/still.tease"].map((path) =>
      plan.files.findIndex((file) => file.path === path),
    );
  const plain = analysed(project("script(path)"));
  assert.deepEqual(
    roomsOf(plain.plan).map((room) => plain.waits.fileMayWait(room)),
    [false, false],
  );
  // Pausing the timer due as the wait ends starts its block above the activation the call enters.
  const destination = "script(target.pause() otherwise path)";
  const files = project(destination);
  const { plan, waits } = analysed(files);
  const transfer = plan.instructions.findIndex((instruction) => instruction.kind === "transfer");
  assert.deepEqual(
    [...roomsOf(plan).map((room) => waits.fileMayWait(room)), waits.mayWaitAt(transfer)],
    [true, true, true],
  );
  // The play enters both rooms with the block's wait above them.
  const room = (call: string, from: number, said: string): Expected[] => [
    hiddenTimer(100_000),
    hiddenTimer(500),
    waited(from + 1000)[0],
    stackIn(["go", "main.tease", call]),
    waited(from + 1000)[1],
    FINISHED,
    hiddenTimer(500),
    waited(from + 1000)[2],
    FINISHED,
    waited(from + 2000)[0],
    stackIn(
      ["go", "main.tease", call],
      [null, "rooms/quiet.tease", `call (${destination})`, "file"],
      ["timer expiry", "rooms/quiet.tease", "{ wait 1 s }", "timer"],
    ),
    ...waited(from + 2000).slice(1),
    ...says(said),
  ];
  await playsAsStated({
    files,
    lines: [
      ...room('go("rooms/qui" + "et.tease")', 0, "Quiet."),
      ...room('go("annex/sti" + "ll.tease")', 2000, "Still."),
      closing(),
      "stack",
    ],
  });
});

/** `askInteger "How many?"`: its question said before its request (V30 §20), answered 1. */
const howMany = (stacked: Expected): Expected[] => [
  ...says("How many?"),
  `request interaction interactionKind="number" expectedResult="number" target="standardChat" ui=${canonicalText(
    {
      kind: "number",
      hint: null,
      integer: true,
      accessibleName: { kind: "localizedDefault", key: "number" },
    },
    { sortKeys: true },
  )}`,
  stacked,
  'complete interaction number {"kind":"submittedText","submittedText":"1"}',
  'transcript standardChat "1"',
  'completed interaction completed interactionKind="number" result=1 transcriptText="1"',
];

/** `askChoice "left", "right"`, its first chosen. */
const CHOSEN: readonly string[] = [
  `request interaction interactionKind="choice" expectedResult="choice" target="standardChat" ui=${canonicalText(
    {
      kind: "choice",
      options: [
        { text: "left", value: "left" },
        { text: "right", value: "right" },
      ],
      accessibleName: { kind: "localizedDefault", key: "chooseOption" },
    },
    { sortKeys: true },
  )}`,
  'complete interaction choice {"kind":"selectedOption","optionIndex":0}',
  'transcript standardChat "left"',
  'completed interaction completed interactionKind="choice" result="left" transcriptText="left"',
];

/** A say's reading time, `say "2"`'s: 1,500 ms and the larger of 300 ms a word and 30 ms a character. */
const READING_MS = 1800;

test("at every wait of a played session, each live function, block and file call is marked", async () => {
  // The beat's round and pause(1)'s wait both end at 2 s; the round, the older action, first (`docs/runtime/TIME-AND-MEDIA.md`:
  // by scene time, phase and action ID). Its block interrupts the wait, which stands still meanwhile, and waits in a
  // second `pause` above the first.
  const rounds = stack(["rounds", "rounds(2)"]);
  const paused = stack(["rounds", "rounds(2)"], ["pause", "pause(i)"]);
  const asked = (from: number, last: readonly Expected[]): Expected[] => [
    ...howMany(rounds),
    waited(from + 1000)[0],
    paused,
    ...waited(from + 1000).slice(1),
    ...says("pause 0"),
    ...howMany(rounds),
    waited(from + 2000)[0],
    paused,
    ...last,
  ];
  const beat = timerBlock("{ beats += 1\n pause(beats) }");
  // The reading time of `say "2"` after the first round, which the block held back 1 s.
  const read = 3000 + READING_MS;
  const second = read + 2000 + READING_MS;
  await playsAsStated({
    files: main(
      [
        'function pause(n: integer) { wait 1 s\n say "pause ${n}", instant }',
        "function rounds(n: integer): integer {",
        "  let total = 0",
        '  for i in 0..n { total += askInteger "How many?"\n pause(i) }',
        "  return total",
        "}",
        "let beats = 0",
        "let beat = timer async hidden 2 s { beats += 1\n pause(beats) }",
        'repeat 2 { let got = rounds(2)\n say "${got}" }',
        "exit",
      ].join("\n"),
    ),
    lines: [
      hiddenTimer(2000),
      ...asked(0, [
        "observe 2000",
        FINISHED,
        waited(3000)[0],
        stack(["rounds", "rounds(2)"], ["pause", "pause(i)"], beat, ["pause", "pause(beats)"]),
        'suspended delay deadlineMs=2000 display="hidden" at 2000',
        ...waited(3000).slice(1),
        ...says("pause 1"),
        waited(3000)[2],
      ]),
      ...says("pause 1", "2"),
      `request chatPacingGate deadlineMs=${read} skippable=true`,
      "stack",
      "resumed",
      `observe ${read}`,
      `completed chatPacingGate completed deadlineMs=${read}`,
      ...asked(read, waited(read + 2000).slice(1)),
      ...says("pause 1", "2"),
      `request chatPacingGate deadlineMs=${second} skippable=true`,
      "stack",
      `observe ${second}`,
      `completed chatPacingGate completed deadlineMs=${second}`,
      closing(),
    ],
  });
  // A file call stands below a goto's destination, which waits too: the call and both files are marked.
  const call = 'call "rooms/hall.tease"';
  const files = {
    "main.tease": `function visit { ${call} }\nrepeat 2 { visit() }\nexit`,
    "rooms/hall.tease": 'wait 1 s\nfunction onward { goto "rooms/side.tease" }\nonward()\nend',
    "rooms/side.tease": 'say "Which?", instant\nlet choice = askChoice "left", "right"\nend',
  };
  const { plan, waits } = analysed(files);
  const transfer = plan.instructions.findIndex((instruction) => instruction.kind === "transfer");
  assert.deepEqual(
    [
      ...["rooms/hall.tease", "rooms/side.tease"].map((path) =>
        waits.fileMayWait(plan.files.findIndex((file) => file.path === path)),
      ),
      waits.mayWaitAt(transfer),
    ],
    [true, true, true],
  );
  const visited = stack(["visit", "visit()"], [null, call, "file"]);
  await playsAsStated({
    files,
    lines: [
      waited(1000)[0],
      visited,
      ...waited(1000).slice(1),
      ...says("Which?"),
      ...CHOSEN,
      ...waited(2000),
      ...says("Which?"),
      ...CHOSEN,
      closing(),
      "stack",
    ],
  });
  // A block the script makes due starts inside the function and waits there, above its frame, which the play sees.
  for (const [source, first, call] of [
    [
      "function site { let t = timer async hidden 0 s { wait 1 s } }\nsite()",
      hiddenTimer(0),
      "site()",
    ],
    [
      "let beat = timer async hidden 10 s { wait 1 s }\nfunction site(h) { h.remaining = 0 s }\nsite(beat)",
      hiddenTimer(10_000),
      "site(beat)",
    ],
  ] as const)
    await playsAsStated({
      files: main(`${source}\nwait 2 s\nexit`),
      lines: [
        first,
        FINISHED,
        waited(1000)[0],
        stack(["site", call], timerBlock("{ wait 1 s }")),
        ...waited(1000).slice(1),
        waited(3000)[0],
        "stack",
        ...waited(3000).slice(1),
        closing(),
      ],
    });
});

test("an instruction may start a block where it can make one of the plan's blocks due, waiting or not", () => {
  const timer = "let beat = timer async hidden 10 s { }";
  const media = 'let music = playAudio async "music.mp3" { finish { } }';
  const cases: readonly (readonly [string, string, Instruction["kind"], boolean])[] = [
    ["function f { let t = timer async hidden 0 s { } }\nf()", "zero round", "startTimer", true],
    [
      "function f(d) { let t = timer(duration: d, async: true) { } }\nf(2 s)",
      "computed round",
      "startTimer",
      true,
    ],
    [
      "function f { let t = timer async hidden 5 s { } }\nf()",
      "constant round",
      "startTimer",
      false,
    ],
    [`${timer}\nfunction f(h) { h.remaining = 0 s }\nf(beat)`, "remaining", "assign", true],
    [`${media}\nfunction f(h) { h.position = 10 s }\nf(music)`, "position", "assign", true],
    [`${timer}\nfunction f(h) { h.pause() }\nf(beat)`, "pause, timer block", "evaluate", true],
    [
      `${media}\nfunction f(h) { h.resume() }\nf(music)`,
      "resume, media block only",
      "evaluate",
      true,
    ],
    [
      "function f(h) { h.remaining = 0 s }\nf({ remaining: 1 s })",
      "no block at all",
      "assign",
      false,
    ],
  ];
  for (const [source, name, kind, expected] of cases) {
    const { plan, waits } = analysed(main(`${source}\nwait 2 s\nexit`));
    const sites = inFunction(plan, "f", kind);
    assert.notEqual(sites.length, 0, name);
    assert.deepEqual(
      sites.map((index) => waits.mayStartBlockWithoutWaitingAt(index)),
      sites.map(() => expected),
      name,
    );
  }
});

/** `source`, then a `wait 2 s` and its `exit`, played as stated. */
const ending = (source: string, lines: readonly Expected[]): Promise<void> =>
  playsAsStated({ files: main(`${source}\nwait 2 s\nexit`), lines });

/** The lines of a `wait 2 s` from `from` and the `exit` after it; `stacked`, the stack emptied at its request. */
const end = (from: number, stacked = false): Expected[] => [
  waited(from + 2000)[0],
  ...(stacked ? ["stack"] : []),
  ...waited(from + 2000).slice(1),
  closing(),
];

/** An audio medium of `source`: its request, played once from its start (V30 §22) with the cues `cues`. */
const audio = (source: string, cues = "[]") =>
  `request media media(media="audio" source="${source}" state="running" startAtMs=0 volume=1 repeat={"kind":"once"} cues=${cues} positionMs=0 elapsedMs=0)`;

/** The id of `plan`'s media block, as a medium's cues name it. */
const cueOf = (plan: InstructionPlan): number =>
  plan.functions.find((definition) => definition.handler === "media")!.id;

/** A medium's line: its source, state, volume, position, duration (`null` until loaded) and elapsed playback. */
const medium = (
  source: string,
  state: string,
  positionMs: number,
  durationMs: number | null,
  elapsedMs: number,
): string => `media "${source}" ${state} 1 ${positionMs} ${durationMs} ${elapsedMs}`;

/** An async play's wait until the host reports it loaded, of `durationMs`, and the report (V30 §22). */
const loaded = (source: string, durationMs = 10_000): string[] => [
  'request mediaPlayback until="loaded"',
  medium(source, "running", 0, null, 0),
  `load {"kind":"loaded","durationMs":${durationMs}}`,
  'completed mediaPlayback completed outcome="loaded"',
  medium(source, "running", 0, durationMs, 0),
];

test("every instruction that makes a block due may start one, or leaves the session waiting", async () => {
  // Each block starts at the instruction that made it due, before the main path's next request: inside `site`, or once
  // the call completed, above its caller.
  await ending('function site { let t = timer async hidden 0 s { say "beat", instant } }\nsite()', [
    hiddenTimer(0),
    FINISHED,
    ...says("beat"),
    ...end(0),
  ]);
  await ending(
    "let beat = timer async hidden 10 s { }\nfunction site(h) { h.remaining = 0 s }\nsite(beat)",
    [hiddenTimer(10_000), FINISHED, ...end(0)],
  );
  // A position at its end finishes the medium; its block starts inside `site` and waits there, above its frame.
  await ending(
    'let music = playAudio async "music.mp3" { finish { wait 1 s } }\nfunction site(h) { h.position = 10 s }\nsite(music)',
    [
      audio("music.mp3"),
      ...loaded("music.mp3"),
      "completed media finished",
      waited(1000)[0],
      stack(["site", "site(music)"], ["media cue", "{ wait 1 s }", "media"]),
      medium("music.mp3", "finished", 10_000, 10_000, 0),
      ...waited(1000).slice(1),
      ...end(1000, true),
    ],
  );
  // At 2 s the main path's delay wins the tie with b's round; pause() then ends b's round in a return value, so the block
  // starts once the call completed (a call's arguments: "a block made due in a call's arguments…").
  await ending(
    `${tied}\nfunction site(h) { return h.pause() otherwise 7 }\nwait 2 s\nlet result = site(b)`,
    [
      ...TIED,
      FINISHED,
      waited(3000)[0],
      stack(TIED_BLOCK),
      ...waited(3000).slice(1),
      ...end(3000, true),
    ],
  );
});

/** The first medium of the last operation's state. */
function firstMedium(before: readonly OperationTrace[]): { mediaId: number; segment: number } {
  // EVIDENCE: invariant: `projectRecord`'s state is a projected snapshot whose background actions hold the medium.
  const { backgroundActions } = before.at(-1)!.state as {
    backgroundActions: { kind: string; media?: { mediaId: number; segment: number } }[];
  };
  const { mediaId, segment } = backgroundActions.find((action) => action.kind === "media")!.media!;
  return { mediaId, segment };
}

/**
 * The steps of a play of an async medium that loads as `durationMs` long, then the main path's wait observed at its
 * deadline `nowMs` with no playback reported and again with `progressMs` reported late (`observed`), and a run after
 * the load and after the second. The late report places what playback crossed at its scene time, before now, but
 * catch-up waits for the script, which runs first (`docs/runtime/TIME-AND-MEDIA.md`, "Progress observations").
 */
const lateAt = (nowMs: number, durationMs: number, progressMs: number): PlayStep[] => [
  { kind: "run" },
  (before) => ({
    kind: "reportMediaLoad",
    mediaId: firstMedium(before).mediaId,
    report: { kind: "loaded", durationMs },
  }),
  { kind: "run" },
  { kind: "observeTime", nowMs, reports: [] },
  (before) => ({ kind: "observeTime", nowMs, reports: [{ ...firstMedium(before), progressMs }] }),
  { kind: "run" },
];

/** An observation at `nowMs`, with each medium's progress the host reports. */
const observed = (nowMs: number, ...progress: readonly (readonly [string, number])[]): string =>
  `observe ${nowMs}${progress.length === 0 ? "" : ` progress=${JSON.stringify(progress)}`}`;

test("a media's pause() or resume() commits the playback already reached, which can make a cue due", async () => {
  // The host reports, late, half the 10 s played: the cue at 1 s was crossed at 2 s. The method commits it first, so the
  // cue's block says before the next wait's request (final review of #2842, F5: the methods were taken to start timer
  // blocks only). A pause starts a new segment where playback stands; a running medium's resume starts none, so its
  // record stands at the committed cue until the exit's stop.
  for (const [method, state, heldMs, lastMs] of [
    ["pause", "paused", 5000, 5000],
    ["resume", "running", 1000, 6000],
  ] as const) {
    const files = main(
      `let m = playAudio async "m.mp3" { at 1 s { say "cue", instant } }\nwait 10 s\nm.${method}()\nwait 1 s\nexit`,
    );
    const { plan, waits } = analysed(files);
    const call = plan.instructions.findIndex((instruction) => instruction.kind === "evaluate");
    assert.equal(waits.mayStartBlockWithoutWaitingAt(call), true, method);
    await playsAsStated({
      files,
      operations: [
        ...lateAt(10_000, 60_000, 5000),
        // A running medium's playback at the next wait's end, 1 s on.
        (before) => ({
          kind: "observeTime",
          nowMs: 11_000,
          reports: method === "resume" ? [{ ...firstMedium(before), progressMs: 6000 }] : [],
        }),
        { kind: "run" },
      ],
      lines: [
        audio("m.mp3", `[{"kind":"at","offsetMs":1000,"functionId":${cueOf(plan)}}]`),
        ...loaded("m.mp3", 60_000),
        ...waited(10_000),
        observed(10_000, ["m.mp3", 5000]),
        ...says("cue"),
        waited(11_000)[0],
        medium("m.mp3", state, heldMs, 60_000, heldMs),
        observed(11_000, ...(method === "resume" ? [["m.mp3", 6000] as const] : [])),
        waited(11_000)[2],
        closing(),
        medium("m.mp3", "stopped", lastMs, 60_000, lastMs),
      ],
    });
  }
});

test("stopAudio, a Stage image and a video play commit a media's playback first, which can finish it and make its block due", async () => {
  // The host reports, late, 6 s of the 5 s medium played in 12 s: its end was crossed at 10 s. Stopping or replacing
  // it commits that first, so its finish block is due at the instruction (final review of #2842, F6: both were taken
  // to drop what they commit). A play of a `null` video replaces the running one and does not wait (#3018's contract
  // for #3045, Q2).
  for (const [play, stop, kind] of [
    ["playAudio", "stopAudio", "stopAudio"],
    ["playVideo", 'showImage "image.png"', "showImage"],
    ["playVideo", "playVideo async null", "playMedia"],
  ] as const) {
    const files = main(
      `let m = ${play} async "m.media" { finish { say "finish", instant } }\nwait 12 s\n${stop}\nwait 1 s\nexit`,
    );
    const { plan, waits } = analysed(files);
    const site = plan.instructions.findLastIndex((instruction) => instruction.kind === kind);
    assert.equal(waits.mayStartBlockWithoutWaitingAt(site), true, kind);
    await playsAsStated({
      files,
      operations: lateAt(12_000, 5000, 6000),
      lines: [
        audio("m.media").replace('"audio"', play === "playAudio" ? '"audio"' : '"video"'),
        ...loaded("m.media", 5000),
        ...waited(12_000),
        observed(12_000, ["m.media", 6000]),
        "completed media finished",
        // RECORDED, as `tests/compiler-javascript/waiting/media.test.ts` records it: a `null` file plays a medium of
        // source `""`, stopped at once, and warns (TSW011).
        ...(kind === "playMedia"
          ? [
              audio("").replace('"audio"', '"video"'),
              warning("TSW011", "playVideo async null"),
              "completed media stopped",
            ]
          : []),
        ...says("finish"),
        waited(13_000)[0],
        ...(kind === "showImage" ? ['stage "image.png"'] : []),
        medium("m.media", "finished", 5000, 5000, 5000),
        ...waited(13_000).slice(1),
        closing(),
      ],
    });
  }
  // A play of audio stops nothing, `null` or not: no block is due after it but at its own wait.
  const { plan, waits } = analysed(
    main(
      'let m = playAudio async "m.media" { finish { say "finish", instant } }\nwait 12 s\nplayAudio async null\nwait 1 s\nexit',
    ),
  );
  const site = plan.instructions.findLastIndex((instruction) => instruction.kind === "playMedia");
  assert.equal(waits.mayStartBlockWithoutWaitingAt(site), false);
});

test("a block due by the time a wait catches up is due at the wait", async () => {
  // The jumper runs at 1 s and enters the next file, whose wait or ask leaves the session waiting while observed time
  // is 10 s: catching up makes the persistent timer's block due at 3 s, after that instruction (review of #2842, F1).
  const jump = (next: string): Record<string, string> => ({
    "main.tease": [
      'let later = timer(duration: 3 s, async: true, persist: true) { say "later", instant }',
      'let jumper = timer async hidden 1 s { goto "next.tease" }',
      "wait 10 s",
      "exit",
    ].join("\n"),
    "next.tease": next,
  });
  const jumped = [
    persistentTimer(3000),
    hiddenTimer(1000),
    ...waited(10_000).slice(0, 2),
    FINISHED,
  ];
  const later = [FINISHED, ...says("later")];
  const asked = `request interaction interactionKind="text" expectedResult="string" target="standardChat" ui=${canonicalText(
    { kind: "text", hint: null, accessibleName: { kind: "localizedDefault", key: "answer" } },
    { sortKeys: true },
  )}`;
  for (const [files, lines] of [
    [jump("wait 5 s\nexit"), [...jumped, waited(6000)[0], ...later, waited(6000)[2]]],
    [
      jump('let a = askText "Question?"\nexit'),
      [
        ...jumped,
        ...says("Question?"),
        asked,
        ...later,
        'complete interaction text {"kind":"submittedText","submittedText":"test"}',
        'transcript standardChat "test"',
        'completed interaction completed interactionKind="text" result="test" transcriptText="test"',
      ],
    ],
  ] as const) {
    const { plan, waits } = analysed(files);
    assert.equal(
      waits.fileMayWait(plan.files.findIndex((file) => file.path === "next.tease")),
      true,
    );
    await playsAsStated({ files, lines: [...lines, exit("exit", "next.tease")] });
  }
  // The handle read from a list or a dict is the first `b`; the second's round ends as the main path's wait catches up,
  // after the wait's instruction, so its block starts at the wait and holds it.
  for (const [hold, read] of [
    ["[b]", "hs[0]"],
    ["dict{ one: b }", 'hs["one"]'],
  ] as const)
    await playsAsStated({
      files: main(`${tied}\nlet hs = ${hold}\nwait 2 s\n${read}.pause()\nwait 2 s\nexit`),
      lines: [
        ...TIED,
        waited(4000)[0],
        FINISHED,
        waited(3000)[0],
        stack(TIED_BLOCK),
        'suspended delay deadlineMs=4000 display="hidden" at 2000',
        ...waited(3000).slice(1),
        "stack",
        "resumed",
        ...waited(5000).slice(1),
        closing(),
      ],
    });
});

test("a block queued before an instruction and stopped since does not excuse the next block it makes due", async () => {
  // When busy stops old, old's queued entry goes; fresh is then made due by its own startTimer, and its block says before
  // the main path's wait (review of #2842, F2: a count of the blocks queued when the operation began let that start
  // through unchecked).
  await playsAsStated({
    files: main(
      [
        'let old = timer async hidden 1 s { say "old", instant }',
        "let busy = timer async hidden 0 s { wait 2 s\nold.stop() }",
        'let fresh = timer async hidden 0 s { say "fresh", instant }',
        "wait 1 s",
        "exit",
      ].join("\n"),
    ),
    lines: [
      hiddenTimer(1000),
      hiddenTimer(0),
      FINISHED,
      waited(2000)[0],
      stack(timerBlock("{ wait 2 s\nold.stop() }")),
      "observe 2000",
      FINISHED,
      waited(2000)[2],
      hiddenTimer(0),
      FINISHED,
      ...says("fresh"),
      waited(3000)[0],
      "stack",
      ...waited(3000).slice(1),
      closing(),
    ],
  });
});

test("an instruction that leaves a block's frame is checked for the blocks it makes due first", async () => {
  // The computed goto's destination ends b's round, so b's block is due before the transfer leaves the jumper's frame;
  // b persists, so its block runs in the next file first (review of #2842, F3: every instruction that removed a block's
  // frame was taken for its return work).
  const files = {
    "main.tease": [
      "let b = timer(duration: 100 s, async: true, persist: true) { }",
      "let a = timer async hidden 1 s {",
      '  b = timer(duration: 1 s, async: true, persist: true) { say "b", instant }',
      "}",
      "wait 2 s",
      "let jumper = timer async hidden 0 s {",
      '  goto script(b.pause() otherwise "next.tease")',
      "}",
      "wait 2 s",
      "exit",
    ].join("\n"),
    "next.tease": 'say "next", instant\nwait 1 s\nexit',
  };
  const { plan, waits } = analysed(files);
  const transfer = plan.instructions.findIndex((instruction) => instruction.kind === "transfer");
  assert.equal(waits.mayStartBlockWithoutWaitingAt(transfer), true);
  await playsAsStated({
    files,
    lines: [
      persistentTimer(100_000),
      hiddenTimer(1000),
      ...waited(2000).slice(0, 2),
      FINISHED,
      persistentTimer(1000),
      waited(2000)[2],
      hiddenTimer(0),
      FINISHED,
      FINISHED,
      ...says("b", "next"),
      ...waited(3000),
      exit("exit", "next.tease"),
    ],
  });
});

test("a list with more elements than a call takes arguments is walked", () => {
  // Wider than a native argument spread takes; a source's width has no bound. A user call is lowered out of the list.
  // A handle call stays in it and can start a block that waits.
  const { plan } = analysed(
    main(
      "let beat = timer async hidden 10 s { wait 1 s }\nfunction f(h) { let xs = [0, h.pause()] }\nf(beat)\nwait 20 s\nexit",
    ),
  );
  const at = inFunction(plan, "f", "declareBinding")[0]!;
  const binding = plan.instructions[at]!;
  assert.ok(binding.kind === "declareBinding" && binding.value.kind === "list");
  const list = binding.value;
  const [zero, pause] = list.elements;
  const elements = Array.from({ length: 300_000 }, () => zero!);
  // The same width in a project with no block.
  const { plan: plain } = analysed(main("function f { let xs = [0] }\nf()\nexit"));
  const widened = plain.instructions.map((instruction): Instruction => {
    if (instruction.kind !== "declareBinding" || instruction.value.kind !== "list")
      return instruction;
    return {
      ...instruction,
      value: { ...instruction.value, elements: elements.fill(instruction.value.elements[0]!) },
    };
  });
  assert.equal(
    planWaits({ ...plain, instructions: widened }).functionMayWait(plain.functions[0]!.id),
    false,
  );
  const f = plan.functions.find((definition) => definition.name === "f")!.id;
  // The walk takes the last element first, so the handle call stands at each end.
  const end = elements.length - 1;
  for (const [place, element, mayWait] of [
    [end, pause!, true],
    [0, pause!, true],
    [end, zero!, false],
  ] as const) {
    elements.fill(zero!);
    elements[place] = element;
    const instructions = plan.instructions.map((instruction, index): Instruction =>
      index === at ? { ...binding, value: { ...list, elements } } : instruction,
    );
    const wide = planWaits({ ...plan, instructions });
    assert.deepEqual(
      [wide.mayStartBlockWithoutWaitingAt(at), wide.functionMayWait(f)],
      [mayWait, mayWait],
      `${element.kind} at ${place}`,
    );
  }
});

test("short and named timer forms lower to blocking delays or async timer starts", () => {
  const compiled = plan(
    [
      'timer mystery 2 min "Wait for it"',
      "timer hidden 500 ms",
      'let a = timer async visible 10 s "Deadline" { say "late" }',
      "timer async mystery (1..3) s",
      'let b = timer(duration: 5 s, async: true, display: "hidden", repeat: true, persist: true) { say "tick" }',
      'timer(label: "Named", duration: 3 s)',
      "exit",
    ].join("\n"),
  );
  const waits = compiled.instructions.filter(
    (instruction): instruction is WaitInstruction => instruction.kind === "wait",
  );
  assert.deepEqual(
    waits.map((wait) => [wait.command, wait.display, wait.label !== null]),
    [
      ["timer", "mystery", true],
      ["timer", "hidden", false],
      ["timer", "visible", true],
    ],
  );
  const starts = compiled.instructions.filter(
    (instruction): instruction is StartTimerInstruction => instruction.kind === "startTimer",
  );
  assert.deepEqual(
    starts.map((start) => [
      typeof start.display === "string" ? start.display : "expression",
      start.repeat,
      start.persist,
      start.handlerFunctionId !== null,
      start.destinationTemporary !== null,
    ]),
    [
      ["visible", false, false, true, true],
      ["mystery", false, false, false, false],
      ["expression", true, true, true, true],
    ],
  );
  assert.ok(compiled.functions.every((definition) => definition.handler === "timer"));
  assert.equal(compiled.functions.length, 2);
});
