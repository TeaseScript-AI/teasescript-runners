import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { HANDLE_KINDS, HANDLE_MEMBERS } from "../../src/handle-members.js";
import type { Instruction, InstructionPlan } from "../../src/plan/model.js";
import { planWaits } from "../../src/plan/waits.js";
import { closing, says } from "../compiler-javascript/played.js";
import { wrongRow } from "../compiler-javascript/waiting/played-rows.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * long-comment -- the counting test's contract and its limit, which the tables below cannot show
 * What can make a block due, set against `planWaits`' classes (`blocksItMayStart`, through
 * `mayStartBlockWithoutWaitingAt`). A block becomes due only where the engine writes the queue of due blocks: the
 * writers are `queueDueBlock`, through `queueTimerHandler` and `queueMediaCue`, and the press of a permanent button.
 * `REACHING` names the writers and every function from which one is reachable, up to the operations that reach them
 * (an instruction's handler, a handle operation's dispatch, a host operation, a waiting instruction's catch-up, a
 * block's return work). The test counts, per file of `src/runtime/`, each occurrence of those names and of the queue's
 * as a word outside comments (a call, a definition, an import, a member after a dot, an alias, a destructuring alike),
 * and fails when a count changes, so a new use, writer or path comes to these tables. Its limit: a name built at run
 * time (`object[name]`), or a further use of an alias or a binding already counted, changes no count.
 *
 * The rule the classification keeps: every instruction kind and every handle operation from which a writer is
 * reachable is marked by `blocksItMayStart` or is a waiting instruction (`waitsAt`). Handle operations count at their
 * kind's dispatch function, every member it dispatches alike. The rows below state that for each operation; the tests
 * compare every row with what the analysis answers. A class may be wider than the effect, never narrower (final review
 * of #2842, F5 to F8).
 */

type Class = "timer or media" | "none";

interface HandleRow {
  readonly dispatch: string;
  readonly query: Class;
}

/** Dispatched by a function from which a writer is reachable: marked, every member alike. */
const TIMER_CALL: HandleRow = {
  dispatch: "callTimer → expireTimerAction",
  query: "timer or media",
};
const TIMER_STORE: HandleRow = {
  dispatch: "assignTimerProperty → expireTimerAction",
  query: "timer or media",
};
const MEDIA_CALL: HandleRow = {
  dispatch:
    "callMedia → drainMediaEvents (stop: stopMediaHandle → stopMediaAction → drainMediaEvents)",
  query: "timer or media",
};
const MEDIA_STORE: HandleRow = {
  dispatch: "assignMediaProperty → drainMediaEvents",
  query: "timer or media",
};
/** Reaches no writer. */
const READ: HandleRow = { dispatch: "a computed read of the handle's state", query: "none" };
const UNREACHED = (dispatch: string): HandleRow => ({ dispatch, query: "none" });

/** Per handle operation: `kind.name()` a call, `kind.name =` a store, `kind.name` a read. */
const HANDLE_ROWS: Readonly<Record<string, HandleRow>> = {
  "timer.pause()": TIMER_CALL,
  "timer.resume()": TIMER_CALL,
  "timer.stop()": TIMER_CALL,
  "timer.remaining =": TIMER_STORE,
  "timer.display =": TIMER_STORE,
  "timer.repeatDuration =": TIMER_STORE,
  "timer.remaining": READ,
  "timer.elapsed": READ,
  "timer.display": READ,
  "timer.label": READ,
  "timer.state": READ,
  "timer.repeatDuration": READ,
  "media.pause()": MEDIA_CALL,
  "media.resume()": MEDIA_CALL,
  "media.stop()": MEDIA_CALL,
  "media.position =": MEDIA_STORE,
  "media.remaining =": MEDIA_STORE,
  "media.volume =": MEDIA_STORE,
  "media.position": READ,
  "media.elapsed": READ,
  "media.remaining": READ,
  "media.duration": READ,
  "media.volume": READ,
  "media.state": READ,
  "camera.placement =": UNREACHED("assignCameraProperty"),
  "camera.placement": READ,
  "messageHandle.remove()": UNREACHED("callMessage"),
  "messageHandle.text =": UNREACHED("assignMessageProperty"),
  "messageHandle.text": READ,
  "permanentButton.remove()": UNREACHED("callPermanentButton: removes queued blocks only"),
};

/** Per instruction kind, what reaches a writer from its handler, and the class it gets. */
type InstructionClass =
  | "timer or media"
  | "own block"
  | "by the stored property's name"
  | "waits"
  | "waits, and timer or media for a video"
  | "a block's return work"
  | "none";

const NONE = { reaches: "no writer", query: "none" } as const;

const INSTRUCTION_ROWS = {
  startTimer: {
    reaches:
      "expireTimerAction under `roundDurationMs === 0` (statement-rules/timers.ts), its one path to a writer: a duration written as a constant above zero never takes it (the witness below)",
    query: "own block",
  },
  stopAudio: {
    reaches: "executeStopAudio → stopAllAudio → stopMediaAction",
    query: "timer or media",
  },
  showImage: { reaches: "showImage → stopStageVideo → stopMediaAction", query: "timer or media" },
  assign: {
    reaches: "assign → assignTimerProperty / assignMediaProperty for a handle's property",
    query: "by the stored property's name",
  },
  playMedia: {
    reaches:
      "startMedia → stopStageVideo / stopMediaAction; it waits (`waitsAt`), so the blocks due by then belong to that stop, but a video of a `null` file stops the running video and does not wait",
    query: "waits, and timer or media for a video",
  },
  returnValue: {
    reaches:
      "returnFromFunction → returnFromTimerHandler → processDueWork, only for a block's frame: the boundary after a block, the engine check's `returnVoid` exemption. processDueWork returns while execution is runnable (`runnable(current, blockRunning)` in `processDueWorkThrough`'s loop, operations/observe-time.ts), so a block that interrupted a running function starts no further catch-up before that function's instruction resumes",
    query: "a block's return work",
  },
  returnVoid: { reaches: "as returnValue", query: "a block's return work" },
  declareGlobal: NONE,
  declareSpeaker: NONE,
  setDefaultSpeaker: NONE,
  copyPlayerProfile: NONE,
  enterScope: NONE,
  leaveScope: NONE,
  declareBinding: NONE,
  prepareReference: NONE,
  validateAssignmentTarget: NONE,
  validateCallReceiver: NONE,
  evaluate: NONE,
  jumpIfFalse: NONE,
  jump: NONE,
  loopStart: NONE,
  loopControl: NONE,
  storeTemporary: NONE,
  prepareSaySpeaker: NONE,
  prepareSayContextualSpeaker: NONE,
  prepareSayText: NONE,
  prepareInteractionSpeaker: NONE,
  clearTemporary: NONE,
  clearTemporaries: NONE,
  callFunction: NONE,
  bindSuppliedParameter: NONE,
  beginFunctionDefaults: NONE,
  prepareParameterDefault: NONE,
  bindDefaultParameter: NONE,
  enterFunctionBody: NONE,
  say: NONE,
  wait: NONE,
  showCamera: NONE,
  hideCamera: NONE,
  showPermanentButton: NONE,
  storageWrite: NONE,
  interaction: NONE,
  capture: NONE,
  fileStore: NONE,
  lock: NONE,
  goto: NONE,
  transfer: NONE,
  end: NONE,
  exit: NONE,
} satisfies Record<
  Instruction["kind"],
  { readonly reaches: string; readonly query: InstructionClass }
>;

/** The writers, the functions from which one is reachable, and the operations at the top of those paths. */
const REACHING = [
  "queueDueBlock",
  "queueTimerHandler",
  "queueMediaCue",
  // the press's other writer: catch-up queues an admitted click's block
  "queueClick",
  "pressCapturedPermanentButton",
  "pressButton",
  "expireTimerAction",
  "applyMediaEvent",
  "drainMediaEvents",
  "processDueWork",
  "processDueWorkThrough",
  "settleOtherWork",
  "stopMediaAction",
  "stopMediaHandle",
  "stopAllAudio",
  "stopStageVideo",
  "catchUp",
  "catchUpThrough",
  "returnFromTimerHandler",
  "returnFromFunction",
  "startTimer",
  "showImage",
  "startMedia",
  "executeStopAudio",
  "callTimer",
  "callMedia",
  "assignTimerProperty",
  "assignMediaProperty",
  "reportCapturedMediaLoad",
] as const;

/** Per file, how many times each `REACHING` name occurs in it, with the top each file's uses lead to. */
const ENGINE_SITES: Readonly<Record<string, Readonly<Partial<Record<Reaching, number>>>>> = {
  // the instruction kind's name, in the plan's index of each timer block's start; queueTimerHandler, a path into the
  // writer queueDueBlock, imported and called by the hook that queues a block of a session of generated code
  "chain/creators.ts": { startTimer: 1, queueTimerHandler: 2 },
  // a session of generated code: its driver's catch-up of a waiting session and of one `exit` halted, and `observeTime`'s
  // and an accepted load report's, over its own state (an import and the calls), whose dispatch of other due work settles
  // a time limit, due media, and a timer's round through its hooks (`chain/creators.ts`), which queue a block
  "chain/driver.ts": { catchUpThrough: 3, settleOtherWork: 1, queueClick: 1 },
  // the same, a paused round's resume (a host operation), `playOn`'s time passing through `playInside`'s `catchUp`
  // (declared and built), and a press through pressButton, the writer both sessions call (an import and the call)
  "chain/session.ts": { catchUpThrough: 5, catchUp: 2, pressButton: 2 },
  // `playOn`'s time passing, as `observeTime`'s
  "chain/play-on.ts": { catchUp: 1 },
  // a session of generated code's timer entries: the entry `startTimer` (declared and built), the instruction kind it
  // checks at its place, and imports and calls of today's handle rules, whose hooks queue a block
  "entries/timers.ts": { startTimer: 4, callTimer: 2, assignTimerProperty: 2 },
  // a session of generated code: `stopAudio` and a Stage image's video stop by today's rules (an import and the call
  // each), a media handle's method (`callMedia`, by name, in `methods.ts`), and the hook that queues a cue or finish
  // block through queueMediaCue, a path into the writer queueDueBlock (an import and the call)
  "entries/media.ts": { callMedia: 1, stopAllAudio: 2, stopStageVideo: 2, queueMediaCue: 2 },
  "entries/methods.ts": { callMedia: 2 },
  // a session of generated code: the Stage image entry's name in its interface and its library
  "entries/stage-images.ts": { showImage: 2 },
  // the handle operations: callTimer, a media handle's stop() (stopMediaHandle), assignTimerProperty
  "expression-rules/handles.ts": {
    expireTimerAction: 3,
    drainMediaEvents: 4,
    stopMediaHandle: 2,
    callTimer: 1,
    assignTimerProperty: 1,
  },
  // the Stage image's name in its messages, and a play's stops (an import and the call each)
  "statement-rules/media.ts": { stopMediaAction: 2, stopStageVideo: 2, showImage: 2 },
  // a timer's start under `roundDurationMs === 0` (an import and the call)
  "statement-rules/timers.ts": { expireTimerAction: 2 },
  // queueMediaCue, a path into the writer queueDueBlock (an import and the call), and the media lifecycle that reaches it
  "operations/media-lifecycle.ts": {
    queueDueBlock: 2,
    queueMediaCue: 1,
    applyMediaEvent: 2,
    drainMediaEvents: 2,
    stopMediaAction: 4,
    stopMediaHandle: 1,
    stopAllAudio: 1,
    stopStageVideo: 1,
  },
  // queueDueBlock, the writer: its definition
  "operations/due-blocks.ts": { queueDueBlock: 1 },
  // a media report's stops (an import and the calls)
  "operations/media-reports.ts": { stopMediaAction: 3 },
  // catch-up: its loop over a session's state and its dispatch of due work other than a delay or reading time
  "operations/observe-time.ts": {
    queueClick: 2,
    expireTimerAction: 2,
    applyMediaEvent: 2,
    processDueWorkThrough: 2,
    settleOtherWork: 2,
    catchUpThrough: 1,
  },
  // pressButton, the writer a session of generated code calls
  "operations/press-permanent-button.ts": { pressButton: 1 },
  // queueTimerHandler, a path into the writer queueDueBlock (an import and the call), and a timer's expiry
  "operations/timer-lifecycle.ts": {
    queueDueBlock: 2,
    queueTimerHandler: 1,
    expireTimerAction: 1,
    startTimer: 1,
  },
  // instruction kinds' names: which instructions a random draw may pause at
  "random/random-control.ts": { startTimer: 1, showImage: 1 },
};

/** Per file, how many times the queue of due blocks (`pendingTimerHandlers`) occurs in it, and what the file does with it. */
const QUEUE_USES: Readonly<Record<string, number>> = {
  // reads; a removed button's queued blocks leave it (splice); names it among the fields the projection, the busy rule
  // (`busyButtons`, `buttonBusy`) and a removal read (types)
  "background/permanent-buttons.ts": 7,
  // reads the first queued block's timer, which a block's start takes, and its media, whose handle may still be to store
  // (also a type)
  "chain/blocks.ts": 3,
  // the generated state's queue, its entries without a creator (a type)
  "chain/chain.ts": 1,
  // the hook adds through queueTimerHandler, a path into the writer; reads, to keep a queued block's creator; a save
  // writes and reads each entry's creator, and counts what a play's cues still owe
  "chain/creators.ts": 8,
  // reads, to write what a play's record keeps while its blocks are queued or run (types)
  "chain/media-saves.ts": 5,
  // queueClick, a writer: an admitted click's block joins the queue (push)
  "chain/driver.ts": 1,
  // reads its length, the view's queued blocks
  "chain/host-operations.ts": 1,
  // reads its length, for the timed work `playOn` hands its host
  "chain/play-on.ts": 1,
  // the hook hands it to queueMediaCue, a path into the writer
  "entries/media.ts": 1,
  // reads each queued block's timer, whose settled record stays while it is queued
  "chain/session.ts": 1,
  // the field's name, in a save's list of the state's keys; a save writes the queue with its creators, and hands it to
  // the writer of a media record
  "chain/save.ts": 5,
  // names the queue among the fields catch-up reads, its entries by session (a type)
  "operations/catch-up-state.ts": 2,
  // dropQueuedCues names it in its state's type, reads and removes (splice)
  "operations/media-lifecycle.ts": 4,
  // reads its length
  "operations/observe-time.ts": 1,
  // pressButton, a writer: push; names it in an entry's type
  "operations/press-permanent-button.ts": 2,
  // a block starts: reads the first entry, which leaves the queue (shift); names it among the fields a start reads (a
  // type)
  "operations/timer-handlers.ts": 3,
  // reads; names it among the fields a timer's state holds (a type); dropQueuedExpiryBlocks removes (splice); the session's end empties it (`length =`)
  "operations/timer-lifecycle.ts": 7,
  // a departure removes the work of the activations left (splice), of either session's state (a type)
  "operations/transfers.ts": 2,
  // a new session's empty queue
  "snapshot/snapshot-construction.ts": 1,
  // the field's declaration
  "snapshot/state.ts": 1,
};

type Reaching = (typeof REACHING)[number];

/** Each `.ts` file of `src/runtime/` without its comments. */
function engineSources(): [string, string][] {
  const root = new URL("../../../src/runtime/", import.meta.url);
  return (
    readdirSync(root, { encoding: "utf8", recursive: true })
      // The value trace's owner table names entries as keys and reaches nothing (#3027 step 7).
      .filter((file) => file.endsWith(".ts") && file !== "chain/trace-owners.ts")
      .sort()
      .map((file) => [
        file,
        readFileSync(new URL(file, root), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gmu, ""),
      ])
  );
}

/** Per file, how many times each of `words` occurs in it as a word, the files and words that occur only. */
function wordCounts(words: readonly string[]): Record<string, Record<string, number>> {
  const counts: Record<string, Record<string, number>> = {};
  for (const [file, text] of engineSources())
    for (const word of words) {
      const found = text.match(new RegExp(String.raw`\b${word}\b`, "gu"))?.length ?? 0;
      if (found > 0) (counts[file] ??= {})[word] = found;
    }
  return counts;
}

test("each occurrence of a queue writer's name, of a function that reaches one, and of the queue is counted", () => {
  assert.deepEqual(wordCounts(REACHING), ENGINE_SITES);
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(wordCounts(["pendingTimerHandlers"])).map(([file, counts]) => [
        file,
        counts.pendingTimerHandlers,
      ]),
    ),
    QUEUE_USES,
  );
});

/** The operations `HANDLE_MEMBERS` gives, as `HANDLE_ROWS` names them. */
function handleOperations(): string[] {
  return HANDLE_KINDS.flatMap((kind) => {
    const { methods, properties } = HANDLE_MEMBERS[kind];
    return [
      ...Object.keys(methods).map((name) => `${kind}.${name}()`),
      ...Object.entries(properties).flatMap(([name, property]) => [
        `${kind}.${name}`,
        ...(property.assign === undefined ? [] : [`${kind}.${name} =`]),
      ]),
    ];
  });
}

function compiled(files: Readonly<Record<string, string>>): InstructionPlan {
  const result = compileProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { images: [], globals: ["hostValue"] },
  );
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
    JSON.stringify(files),
  );
  return result.plan!;
}

test("every handle operation the runtime dispatches has its own row, reads included, and every row is one", () => {
  const operations = handleOperations();
  assert.deepEqual(
    operations.filter((operation) => !Object.hasOwn(HANDLE_ROWS, operation)),
    [],
  );
  assert.deepEqual(
    Object.keys(HANDLE_ROWS).filter((row) => !operations.includes(row)),
    [],
  );
});

test("the analysis gives each handle operation its row's class", () => {
  // The plan holds a timer and a media block, so either class can start one; a handle's kind is not in the plan.
  // Each operation is called on outside data, whose kind the checker leaves to the run.
  const head =
    'let beat = timer async hidden 10 s { }\nlet music = playAudio async "music.mp3" { finish { } }';
  // `timer.pause()` and `media.pause()` give one untyped statement.
  const plans = new Map<string, InstructionPlan>();
  for (const operation of handleOperations()) {
    const row = HANDLE_ROWS[operation]!;
    const name = operation.replace(/^\w+\./u, "").replace(/\(\)$| =$/u, "");
    const [statement, kind]: readonly [string, Instruction["kind"]] = operation.endsWith("()")
      ? [`h.${name}()`, "evaluate"]
      : operation.endsWith(" =")
        ? [`h.${name} = v`, "assign"]
        : [`let read = h.${name}`, "declareBinding"];
    const plan =
      plans.get(statement) ??
      compiled({
        "main.tease": `${head}\nfunction f(h, v) { ${statement} }\nf(hostValue, 1)\nexit`,
      });
    plans.set(statement, plan);
    const f = plan.functions.find((definition) => definition.name === "f")!;
    const sites = plan.instructions.flatMap((instruction, index) =>
      instruction.kind === kind && index >= f.entryInstruction && index < f.endInstruction
        ? [index]
        : [],
    );
    assert.notEqual(sites.length, 0, operation);
    const waits = planWaits(plan);
    assert.deepEqual(
      sites.map((index) => waits.mayStartBlockWithoutWaitingAt(index)),
      sites.map(() => row.query === "timer or media"),
      operation,
    );
  }
});

/**
 * Sources that together hold every instruction kind and no handle method call. Each holds a timer block, so a class
 * that marks a kind it should not, or leaves one unmarked it should, changes the answer at that kind; the third holds
 * a timer whose round may be 0 (its duration is computed) beside one of a constant duration.
 */
const ALL_KINDS: readonly Record<string, string>[] = [
  {
    "main.tease":
      'speaker guide {\n    firstName: "Ann"\n}\nspeaker guide\nglobal level = 1\nplayer.copyFrom(playerProfile)\nlet beat = timer async hidden 10 s { }\nsay as guide "Hi ${level}", instant\nlet answer = askText as guide "Name?"\nsay "${answer}"\nexit',
  },
  {
    "main.tease":
      'let beat = timer async hidden 10 s { }\nfunction f(a, b = 2) {\n    if a > 1 {\n        let big = a + b\n        return big\n    }\n    return b\n}\nfunction g {\n    say "g", instant\n}\nlet items = [0, 1]\nitems[f(1)] = 3\nitems[0] += f(2)\nitems.add(4)\ng()\nrepeat 2 {\n    wait 1 s\n}\nfor x in items {\n    if x > 0 {\n        break\n    } else {\n        continue\n    }\n}\nlet i = 0\nwhile i < 2 {\n    i += 1\n}\nlet n = f(1) otherwise 0\nexit',
  },
  {
    "main.tease":
      'let t = timer async hidden 1 s { }\nlet d = 1 s\nlet z = timer async hidden d { }\nlet m = playAudio async "m.mp3" { finish { } }\nplayVideo async "v.mp4"\nshowImage "image.png"\nshowCamera\nhideCamera\nshowPermanentButton "Go" { }\nstopAudio\nsave 1 as "k"\nlet photo = takePhoto()\nif photo != null {\n    let h = hashFile(photo)\n}\nlet locked = encryptText("x", password: "p", publicKey: false, timeLock: false)\nexit',
  },
  {
    "main.tease":
      'let beat = timer async hidden 10 s { }\nfunction f(n) {\n    return n\n}\nsay "${f(1)}", instant\nsay "a", f(1) * 1 s\nshowButton "Go ${f(3)}"\nlet items = [0]\nitems.add(f(2))\nlet total = f(f(1))\nexit',
  },
  {
    "main.tease":
      'let beat = timer async hidden 10 s { }\ncall "b.tease"\ngoto later\nsay "skipped", instant\nlabel later\ngoto "c.tease"',
    "b.tease": 'say "b", instant\nend',
    "c.tease": 'say "c", instant\nexit',
  },
];

test("the analysis gives every instruction kind its row's class", () => {
  const storeMarked = new Set(
    Object.entries(HANDLE_ROWS).flatMap(([operation, row]) =>
      operation.endsWith(" =") && row.query === "timer or media"
        ? [operation.replace(/^\w+\./u, "").replace(/ =$/u, "")]
        : [],
    ),
  );
  const seen = new Set<string>();
  const ownBlock: boolean[] = [];
  for (const files of ALL_KINDS) {
    for (const source of Object.values(files))
      assert.doesNotMatch(source, /\.(pause|resume|stop)\(/u, "no handle method call");
    const plan = compiled(files);
    const waits = planWaits(plan);
    const blocks = plan.functions.some(
      (definition) => definition.handler === "timer" || definition.handler === "media",
    );
    assert.ok(blocks, JSON.stringify(files));
    plan.instructions.forEach((instruction, index) => {
      seen.add(instruction.kind);
      const row: { readonly query: InstructionClass } = INSTRUCTION_ROWS[instruction.kind];
      // A timer starts its own block unless its duration is a constant above zero: here, unless it is written `N s`.
      const own = instruction.kind === "startTimer" && instruction.duration.kind !== "duration";
      if (instruction.kind === "startTimer") ownBlock.push(own);
      const expected =
        row.query === "own block"
          ? own
          : row.query === "timer or media"
            ? blocks
            : row.query === "waits, and timer or media for a video"
              ? instruction.kind === "playMedia" && instruction.media === "video" && blocks
              : row.query === "by the stored property's name"
                ? instruction.kind === "assign" &&
                  instruction.target.kind === "property" &&
                  storeMarked.has(instruction.target.name) &&
                  blocks
                : false;
      assert.equal(
        waits.mayStartBlockWithoutWaitingAt(index),
        expected,
        `${instruction.kind} at ${index}: ${row.query}`,
      );
      if (row.query.startsWith("waits")) assert.equal(waits.waitsAt(index), true, instruction.kind);
    });
  }
  assert.deepEqual(
    Object.keys(INSTRUCTION_ROWS).filter((kind) => !seen.has(kind)),
    [],
    "every kind reached",
  );
  assert.ok(ownBlock.includes(true) && ownBlock.includes(false), "the own-block row, both ways");
});

test("a timer of a constant duration above zero never makes its block due at the startTimer", async () => {
  // Observed time 10 s ahead of scene time: the round of a positive constant ends at the next stop, the wait's, never
  // at the instruction; a zero round ends it there, before the wait's request, and so does one written above zero that
  // is whole only as zero (#4130), in both forms the exclusion reads (the negatives; V30 §27). A number before its unit
  // becomes a duration when the timer starts, so its row asks the class alone.
  const source = (duration: string): string =>
    `let t = timer async hidden ${duration} { say "t", instant }\nwait 5 s\nexit`;
  const mayStart = (duration: string): boolean => {
    const plan = compiled({ "main.tease": source(duration) });
    const timer = plan.instructions.findIndex((instruction) => instruction.kind === "startTimer");
    return planWaits(plan).mayStartBlockWithoutWaitingAt(timer);
  };
  const wait = ['request delay deadlineMs=5000 display="hidden"'];
  const block = ["completed timer finished", ...says("t")];
  for (const [duration, roundMs, due] of [
    ["0 s", 0, true],
    ["0.4 ms", 0, true],
    ["1 ms", 1, false],
    ["(1) ms", 1, false],
  ] as const) {
    assert.equal(mayStart(duration), due, duration);
    const lines = [
      "observe 10000",
      `request timer timer(roundDurationMs=${roundMs} display="hidden")`,
      ...(due ? [...block, ...wait] : [...wait, ...block]),
      "completed delay completed deadlineMs=5000",
      closing(),
    ];
    const operations = [{ kind: "observeTime", nowMs: 10_000, reports: [] }] as const;
    const row = { files: source(duration), operations, lines, ways: ["-"] } as const;
    assert.equal(await wrongRow(row), null, duration);
  }
  const split = compiled({ "main.tease": source("(0.4) ms") });
  assert.ok(
    planWaits(split).mayStartBlockWithoutWaitingAt(
      split.instructions.findIndex((instruction) => instruction.kind === "startTimer"),
    ),
  );
  // (the class changed what generated code does for such a round: its generator's revision moved to 69)
  assert.ok(generateJavaScript(split).table.generator >= 69);
  // (a written 0.4 ms is the constant of 0 ms, but for where its text stands)
  const constant = (duration: string): string => {
    const timer = compiled({ "main.tease": source(duration) }).instructions.find(
      (instruction) => instruction.kind === "startTimer",
    );
    return JSON.stringify(
      timer?.kind === "startTimer" ? timer.duration : null,
      (key, value: unknown) => (key === "span" ? undefined : value),
    );
  };
  assert.equal(constant("0.4 ms"), constant("0 ms"));
});
