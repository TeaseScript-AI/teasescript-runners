import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { GeneratedBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { built, compiled } from "./event-holds.cases.js";
import { frozenEntries } from "../../helpers/frozen-files.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A save at a running stop an older action settled, after an operation appended events there (#3346, option A): the
// reader no longer asks the settlement's completion to be the newest event. T1 classes every public operation at such a
// stop, at its `await` hold (#4388), a transfer cleanup's `label` hold (#4476) and a debug build's statement stop
// (#4396); T2 plays the family of the issue's members across the blocks that make the settlement older.

type Build = GeneratedBuild<GeneratedLibrary>;
type Session = GeneratedRuntimeSession;
type Class = "appends" | "changes" | "neither";

const FRESH = {
  seed: 0x1234_5678,
  baseDelayMs: 0,
  delayPerWordMs: 0,
  delayPerCharacterMs: 0,
  persistentScriptStorage: true,
} as const;
const ADMITTED = {
  capturedMedia: {
    holds: (reference: string, kind: string) => kind === "image" && reference.startsWith("photo:"),
  },
};

/** What the save's running-stop check reads. */
function facts(session: Session) {
  const { state, chain } = session.inspectState();
  return {
    status: state.status,
    place: chain.at(-1)?.place,
    settled: state.lastSettlement?.actionId ?? null,
    completion: state.lastSettlement?.completionEventSequence ?? null,
    nextActionId: state.nextActionId,
    nextEventSequence: state.nextEventSequence,
  };
}

const olderSettled = (session: Session) => {
  const { state } = session.inspectState();
  return (
    state.status === "running" &&
    state.foregroundAction === null &&
    state.lastSettlement !== null &&
    state.lastSettlement.actionId < state.nextActionId - 1
  );
};

/** The class of `operate`'s effect on a fork of `session`, whose save after it is written and read back. */
function classOf(session: Session, build: Build, operate: (fork: Session) => void): Class {
  const fork = session.fork();
  const before = facts(fork);
  try {
    operate(fork);
  } catch (error) {
    assert.ok(error instanceof TypeError, String(error));
  }
  const after = facts(fork);
  // EVIDENCE: `before` is `facts`' record, whose own keys are its type's.
  const moved = (Object.keys(before) as (keyof typeof before)[]).filter(
    (key) => after[key] !== before[key],
  );
  const save = fork.exportSave();
  assert.equal(restoreGeneratedSession(build, save).exportSave(), save);
  return moved.length === 0
    ? "neither"
    : moved.every((key) => key === "nextEventSequence")
      ? "appends"
      : "changes";
}

/** A stop an older action settled: the session, its build, and what its calls name. */
interface Stop {
  readonly session: Session;
  readonly build: Build;
  readonly mediaId: number;
  readonly settled: Record<string, unknown>;
}

/**
 * One form of an operation: its call, and its class at the release build's running stop, at the event hold, and at a
 * debug build's statement stop.
 */
interface Form {
  readonly form: string;
  readonly call: (session: Session, stop: Stop) => void;
  readonly running: Class;
  readonly held: Class;
  readonly statement: Class;
}

const READ = (name: keyof Session): readonly Form[] => [
  {
    form: "",
    call: (session) => {
      // EVIDENCE: each name `READ` is given below is a method of the session that takes no argument.
      const read = session[name] as () => void;
      read.call(session);
    },
    running: "neither",
    held: "neither",
    statement: "neither",
  },
];

/** Every public operation, each form classed; a member added fails the type check until it is classed here. */
const OPERATIONS: { readonly [K in keyof Session]: readonly Form[] } = {
  run: [
    { form: "", call: (s) => s.run(), running: "changes", held: "neither", statement: "neither" },
  ],
  // A release build refuses `step` and `stepToEvent`; at a hold each releases it.
  step: [
    { form: "", call: (s) => s.step(), running: "neither", held: "changes", statement: "changes" },
  ],
  stepToEvent: [
    {
      form: "",
      call: (s) => s.stepToEvent(),
      running: "neither",
      held: "changes",
      statement: "changes",
    },
  ],
  resumeRandomDraw: [
    {
      form: "",
      call: (s) => s.resumeRandomDraw({ drawId: 1, outcome: "natural" }),
      running: "neither",
      held: "neither",
      statement: "neither",
    },
  ],
  runOn: [
    { form: "", call: (s) => s.runOn(), running: "changes", held: "changes", statement: "changes" },
  ],
  observeTime: [
    {
      form: "at the same time",
      call: (s) => s.observeTime(s.inspectState().state.observedSessionTimeMs, []),
      running: "neither",
      held: "neither",
      statement: "neither",
    },
    {
      form: "far later, with the medium's progress",
      call: (s, { mediaId }) => s.observeTime(9_500, [{ mediaId, segment: 1, progressMs: 9_500 }]),
      running: "neither",
      held: "neither",
      statement: "neither",
    },
  ],
  completeAction: [
    {
      form: "of the settled action",
      call: (s, { settled }) => s.completeAction(settled, ADMITTED),
      running: "neither",
      held: "neither",
      statement: "neither",
    },
  ],
  applyExternalStorageEdit: [
    {
      form: "",
      call: (s) => s.applyExternalStorageEdit({ key: "external", value: 1 }),
      running: "appends",
      held: "appends",
      statement: "appends",
    },
  ],
  updateInteraction: [
    {
      form: "",
      call: (s, { settled }) =>
        s.updateInteraction({
          actionId: settled.actionId,
          kind: "draftForm",
          fieldId: "x",
          value: "y",
        }),
      running: "neither",
      held: "neither",
      statement: "neither",
    },
  ],
  reportMediaLoad: [
    {
      form: "loaded again",
      call: (s, { mediaId }) => s.reportMediaLoad(mediaId, { kind: "loaded", durationMs: 10_000 }),
      running: "neither",
      held: "neither",
      statement: "neither",
    },
    {
      form: "failed",
      call: (s, { mediaId }) => s.reportMediaLoad(mediaId, { kind: "failed" }),
      running: "appends",
      held: "appends",
      // Past the medium's end its drain would let the `finish` block start, so at a statement stop it waits (#4396).
      statement: "neither",
    },
  ],
  pressPermanentButton: [
    {
      form: "",
      call: (s) => s.pressPermanentButton(s.permanentButtonProjection()[0]!.buttonId),
      running: "neither",
      held: "neither",
      statement: "neither",
    },
  ],
  setDebugMode: [
    {
      form: "",
      call: (s) => s.setDebugMode(true),
      running: "neither",
      held: "neither",
      statement: "neither",
    },
  ],
  recordContinueCapture: [
    {
      form: "",
      call: (s) => s.recordContinueCapture({ wallClockMs: 1_700_000_000_000 }),
      running: "neither",
      held: "neither",
      statement: "neither",
    },
  ],
  forkInto: [
    {
      form: "its own build",
      call: (s, { build }) => s.forkInto(build),
      running: "neither",
      held: "neither",
      statement: "neither",
    },
  ],
  view: READ("view"),
  statementStop: READ("statementStop"),
  eventStop: READ("eventStop"),
  stepping: READ("stepping"),
  standing: READ("standing"),
  missingNames: READ("missingNames"),
  ended: READ("ended"),
  callStack: READ("callStack"),
  temporalPresentation: READ("temporalPresentation"),
  answerPresentation: READ("answerPresentation"),
  stageProjection: READ("stageProjection"),
  mediaPlaybackProjection: READ("mediaPlaybackProjection"),
  permanentButtonProjection: READ("permanentButtonProjection"),
  inspectState: READ("inspectState"),
  variables: READ("variables"),
  exportSave: READ("exportSave"),
  savedValues: READ("savedValues"),
  fork: READ("fork"),
};

const loadedMedia = (session: Session) =>
  session.inspectState().state.backgroundActions.find((action) => action.kind === "media")!;
function load(session: Session, durationMs: number) {
  const action = loadedMedia(session);
  assert.ok(action.kind === "media");
  const result = session.reportMediaLoad(action.media.mediaId, { kind: "loaded", durationMs });
  assert.equal(result.outcome.kind, "accepted");
  return action.media.mediaId;
}

/** The kept plan's stop: a timer's block took a delay while a password ask waited, which then settled older. */
async function runningStop(): Promise<Stop> {
  const plan = compileValidPlan(
    'let b = showPermanentButton "Press" {\n    say "pressed", instant\n}\nlet later = timer async 5 s\nlet m = playAudio async "m.mp3" {\n    at 9 s {\n        say "cue", instant\n    }\n}\nlet t = timer async 1 s {\n    wait 500 ms\n    say "tick", instant\n}\nlet p = askPassword("Secret?")\nsay "got it", instant\nexit\n',
  );
  const build = await loadPlay(plan, generateJavaScript(plan));
  const session = createFreshGeneratedSession(build, FRESH);
  session.run();
  const mediaId = load(session, 10_000);
  for (const step of ["run", 1000, "run", 1500, "run"] as const)
    if (step === "run") session.run();
    else session.observeTime(step, []);
  const action = session.view().foregroundAction!;
  const settled = {
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "password",
    payload: { kind: "submittedPassword", hash: "a".repeat(64) },
  };
  session.completeAction(settled, ADMITTED);
  assert.ok(olderSettled(session));
  return { session, build, mediaId, settled };
}

/**
 * An `await` hold an older action's settlement holds (`reader-roles.md` section 5): a timer's block parks a timed ask
 * and takes a delay; the ask's deadline settles in the command's own catch-up, which the hold follows.
 */
async function heldStop(): Promise<Stop> {
  const build = await built(
    compiled({
      "main.tease":
        'let b = showPermanentButton "Press" {\n    say "pressed", instant\n}\nlet m = playAudio async "m.mp3"\nlet t = timer async 100 ms {\n    wait 200 ms\n}\nlet got = showButton "Continue", timeout: 1 s\nsay "after ${got}", instant\nexit\n',
    }),
  );
  const session = createFreshGeneratedSession(build, FRESH);
  session.run();
  const mediaId = load(session, 10_000);
  session.run();
  const ask = session.view().foregroundAction!;
  session.observeTime(100);
  session.run();
  session.observeTime(300);
  session.observeTime(1200);
  assert.deepEqual(
    session.stepToEvent().events.map(({ kind }) => kind),
    ["actionCompleted"],
  );
  assert.equal(session.eventStop()?.role, "await");
  assert.ok(olderSettled(session));
  const settled = {
    actionId: ask.actionId,
    actionKind: "interaction",
    interactionKind: "button",
    payload: { kind: "activate" },
  };
  return { session, build, mediaId, settled };
}

/**
 * A transfer cleanup's hold at a `label` row (#4476): the `goto` stopped the timer and kept the persistent button and the
 * medium; the timed ask settled at the observed time, which the hold has caught up with.
 */
async function cleanupStop(): Promise<Stop> {
  const build = await built(
    compiled({
      "main.tease":
        'let b = showPermanentButton "Press", persist: true {\n    say "pressed", instant\n}\nlet m = playAudio async "m.mp3"\nlet t = timer async 9 s\nlet got = showButton "Continue", timeout: 1 s\ngoto there\nlabel there\nsay "after ${got}", instant\nexit\n',
    }),
  );
  const session = createFreshGeneratedSession(build, FRESH);
  session.run();
  const mediaId = load(session, 10_000);
  session.run();
  const ask = session.view().foregroundAction!;
  session.observeTime(1000);
  for (let turn = 0; turn < 5 && session.eventStop()?.role !== "label"; turn += 1)
    session.stepToEvent();
  assert.equal(session.eventStop()?.role, "label");
  assert.equal(session.permanentButtonProjection()[0]?.text, "Press");
  const settled = {
    actionId: ask.actionId,
    actionKind: "interaction",
    interactionKind: "button",
    payload: { kind: "activate" },
  };
  return { session, build, mediaId, settled };
}

/**
 * A root statement stop of a debug build after that hold (#4396), beside the button's block and a medium with a
 * `finish` block whose progress passed its end: a failed report there would let the block start.
 */
async function statementStop(): Promise<Stop> {
  const build = await built(
    compiled({
      "main.tease":
        'let b = showPermanentButton "Press" {\n    say "pressed", instant\n}\nlet m = playAudio async "m.mp3" {\n    finish {\n        say "finished", instant\n    }\n}\nlet t = timer async 100 ms {\n    wait 200 ms\n}\nlet got = showButton "Continue", timeout: 1 s\nsay "after ${got}", instant\nexit\n',
    }),
  );
  const session = createFreshGeneratedSession(build, FRESH);
  session.run();
  const mediaId = load(session, 10_000);
  session.run();
  const ask = session.view().foregroundAction!;
  session.observeTime(100);
  session.run();
  session.observeTime(300);
  session.observeTime(1200);
  session.stepToEvent();
  session.step();
  assert.ok(session.statementStop() !== null);
  session.observeTime(1200, [{ mediaId, segment: 1, progressMs: 12_000 }]);
  const settled = {
    actionId: ask.actionId,
    actionKind: "interaction",
    interactionKind: "button",
    payload: { kind: "activate" },
  };
  return { session, build, mediaId, settled };
}

test("every public operation of a session of generated code is classed by what it does at a running stop an older action settled, at an await hold there, at a transfer cleanup's label hold, and at a statement stop", async () => {
  const names = Object.getOwnPropertyNames(GeneratedRuntimeSession.prototype).filter(
    (name) => name !== "constructor",
  );
  assert.deepEqual([...names].sort(), Object.keys(OPERATIONS).sort());
  for (const [at, stop] of [
    ["running", await runningStop()],
    ["held", await heldStop()],
    ["label", await cleanupStop()],
    ["statement", await statementStop()],
  ] as const) {
    const save = stop.session.exportSave();
    assert.equal(restoreGeneratedSession(stop.build, save).exportSave(), save);
    const classes = (of: (form: Form) => Class) =>
      Object.fromEntries(
        Object.entries(OPERATIONS).flatMap(([name, forms]) =>
          forms.map((form) => [`${name} ${form.form}`, of(form)]),
        ),
      );
    // A `label` hold classes each form as the `await` hold does: a hold of every role answers alike (#4476).
    assert.deepEqual(
      classes((form) => classOf(stop.session, stop.build, (fork) => form.call(fork, stop))),
      classes((form) => form[at === "label" ? "held" : at]),
      at,
    );
  }
});

test("the forms that need their own stop: a medium's first load report, and Step in a debug build", async () => {
  // T2's first-load row: a blocking play a block's goto left before it loaded; the stop is the called file's delay, older
  // than its block's timer. Its first `loaded` report warns per cue out of reach, or for an empty range ends the medium.
  const row = ROWS["first load of 5000 ms × timer"]!;
  const room = planOf(row.source);
  const build = await loadPlay(room, generateJavaScript(room));
  const session = createFreshGeneratedSession(build, FRESH);
  for (const operation of row.operations!) apply(session, operation);
  assert.ok(olderSettled(session));
  for (const [durationMs, kind] of [
    [30_000, "neither"],
    [5_000, "appends"],
    [500, "appends"],
  ] as const)
    assert.equal(
      classOf(session, build, (fork) => fork.reportMediaLoad(1, { kind: "loaded", durationMs })),
      kind,
      `first load, ${durationMs} ms`,
    );
  const debug = await built(
    compiled({
      "main.tease":
        'let t = timer async 1 s {\n    wait 500 ms\n}\nwait 2 s\nsay "first", instant\nexit\n',
    }),
  );
  const stepped = createFreshGeneratedSession(debug, FRESH);
  stepped.run();
  stepped.observeTime(1000, []);
  stepped.run();
  stepped.observeTime(1500, []);
  stepped.run();
  stepped.observeTime(2500, []);
  assert.ok(olderSettled(stepped));
  assert.equal(
    classOf(stepped, debug, (fork) => fork.step()),
    "neither",
  );
});

// T2: the family of point 4 of the kept plan, each axis whole but not the whole product: 23 rows.

const BODIES: Readonly<Record<string, string>> = {
  delay: "wait 500 ms",
  chatPacingGate: 'say "reading", 500 ms',
  interaction: 'let a = askText("In block?")',
  mediaPlayback: 'playAudio "tone.mp3"',
  storageWrite: 'save 77 as "inside"',
  capture: "let p = takePhoto()",
  timer: "let later = timer async 10 s",
  media: 'let inner = playAudio async "inner.mp3"',
  permanentButton: 'let inner = showPermanentButton "Inner" {\n        say "inner", instant\n    }',
};
const ROOTS: Readonly<Record<string, string>> = {
  chatPacingGate: 'say "root reading", 4 s',
  interaction: 'let r = askText("Root?")',
  mediaPlayback: 'playAudio "root.mp3"',
};
type Interrupt = "timer" | "button" | "media";
const INTERRUPTS: readonly Interrupt[] = ["timer", "button", "media"];

function familySource(interrupt: Interrupt, body: string, root = "wait 4 s") {
  const block = `{\n    ${body}\n    say "block done", instant\n}`;
  const head =
    interrupt === "timer"
      ? `let t = timer async 1 s ${block}`
      : interrupt === "button"
        ? `let b = showPermanentButton "Go" ${block}`
        : `let m = playAudio async "cue.mp3" {\n    at 1 s ${block.replace(/\n/g, "\n    ")}\n}`;
  return `let bg = playAudio async "bg.mp3"\n${head}\n${root}\nsay "root done", instant\nwait 1 s\nexit\n`;
}

type Operation =
  | { readonly kind: "run" }
  | { readonly kind: "load"; readonly mediaId: number; readonly durationMs: number }
  | { readonly kind: "press"; readonly buttonId: number }
  | {
      readonly kind: "observe";
      readonly atMs: number;
      readonly media: readonly { mediaId: number; segment: number; progressMs: number }[];
    }
  | { readonly kind: "complete"; readonly request: Record<string, unknown> }
  | { readonly kind: "edit" }
  | { readonly kind: "fail"; readonly mediaId: number }
  | { readonly kind: "firstLoad"; readonly durationMs: number };

/** What either engine's operations give: their events, and an outcome where they have one. */
interface Result {
  readonly events?: readonly object[];
  readonly outcome?: { readonly kind: string };
}

/** What a host session answers here. */
interface Host {
  run(): Result;
  reportMediaLoad(mediaId: unknown, report: unknown): Result;
  pressPermanentButton(buttonId: unknown): Result;
  observeTime(nowMs: unknown, reports?: unknown): Result;
  completeAction(request: unknown, options: typeof ADMITTED): Result;
  applyExternalStorageEdit(edit: unknown): Result;
}

function apply(session: Host, operation: Operation): Result {
  switch (operation.kind) {
    case "run":
      return session.run();
    case "load":
      return session.reportMediaLoad(operation.mediaId, {
        kind: "loaded",
        durationMs: operation.durationMs,
      });
    case "press":
      return session.pressPermanentButton(operation.buttonId);
    case "observe":
      return session.observeTime(operation.atMs, operation.media);
    case "complete":
      return session.completeAction(operation.request, ADMITTED);
    case "edit":
      return session.applyExternalStorageEdit({ key: "external", value: "after the settlement" });
    case "fail":
      return session.reportMediaLoad(operation.mediaId, { kind: "failed" });
    case "firstLoad":
      return session.reportMediaLoad(1, { kind: "loaded", durationMs: operation.durationMs });
  }
}

/** The play's next host operation, read from the generated session: a run, a load, the button, time, an answer. */
function nextOperation(
  session: Session,
  interrupt: Interrupt,
  seen: { pressed: boolean; blockDone: boolean; loads: Map<number, number> },
): Operation {
  const { state, chain } = session.inspectState();
  if (
    state.status === "running" ||
    state.status === "ready" ||
    state.currentSessionTimeMs < state.observedSessionTimeMs
  )
    return { kind: "run" };
  const length = (source: string) => (source === "bg.mp3" ? 60_000 : 2_000);
  for (const action of state.backgroundActions)
    if (action.kind === "media" && !action.media.loaded) {
      seen.loads.set(action.media.mediaId, state.currentSessionTimeMs);
      return {
        kind: "load",
        mediaId: action.media.mediaId,
        durationMs: length(action.media.source),
      };
    }
  const action = state.foregroundAction;
  if (
    interrupt === "button" &&
    !seen.pressed &&
    state.currentSessionTimeMs >= 1000 &&
    action?.kind === "delay"
  ) {
    seen.pressed = true;
    return { kind: "press", buttonId: session.permanentButtonProjection()[0]!.buttonId };
  }
  assert.ok(action !== null, "waiting without a foreground action");
  const atMs = state.currentSessionTimeMs + 500;
  const media = state.backgroundActions.flatMap((candidate) =>
    candidate.kind === "media" && candidate.media.loaded && seen.loads.has(candidate.media.mediaId)
      ? [
          {
            mediaId: candidate.media.mediaId,
            segment: candidate.media.segment,
            progressMs: Math.min(
              atMs - seen.loads.get(candidate.media.mediaId)!,
              length(candidate.media.source),
            ),
          },
        ]
      : [],
  );
  // The root's own ask waits for the block: answered first, it would settle before anything parked it.
  const rootAsk = action.kind === "interaction" && chain.length === 1 && !seen.blockDone;
  const actionId = action.actionId;
  switch (rootAsk ? "delay" : action.kind) {
    case "interaction":
      return {
        kind: "complete",
        request: {
          actionId,
          actionKind: "interaction",
          interactionKind: action.kind === "interaction" ? action.interactionKind : "",
          payload: { kind: "submittedText", submittedText: "Ada" },
        },
      };
    case "storageWrite":
      return {
        kind: "complete",
        request: { actionId, actionKind: "storageWrite", payload: { kind: "stored" } },
      };
    case "capture":
      return {
        kind: "complete",
        request: {
          actionId,
          actionKind: "capture",
          payload: { kind: "captured", media: { kind: "image", reference: "photo:1" } },
        },
      };
    default:
      return { kind: "observe", atMs, media };
  }
}

/** Each event's kind, sequence and code, settlement kind or text: the terms both engines' plays are compared in. */
function signature(result: Result) {
  /* EVIDENCE:
   * a session's events are records of a `kind` and a `sequence`, and a code, a settlement or a text where their kind
   * has one.
   */
  const events = (result.events ?? []) as readonly {
    readonly kind: string;
    readonly sequence: number;
    readonly code?: string;
    readonly settlement?: { readonly actionKind: string };
    readonly text?: string;
  }[];
  return events.map(({ kind, sequence, code, settlement, text }) => [
    kind,
    sequence,
    code ?? settlement?.actionKind ?? text ?? null,
  ]);
}

/** A play from here to its end, a second observed at a time; each result whole, or in `signature`'s terms. */
function playOn<T>(
  session: Host,
  state: () => { status: string; currentSessionTimeMs: number },
  terms: (result: Result) => T,
) {
  const results: T[] = [];
  for (let turn = 0; turn < 40; turn += 1) {
    const { status, currentSessionTimeMs } = state();
    if (status === "halted" || status === "failed")
      return { results, end: `${status}@${currentSessionTimeMs}` };
    results.push(
      terms(
        status === "running"
          ? session.run()
          : session.observeTime(currentSessionTimeMs + 1_000, []),
      ),
    );
  }
  throw new Error("A play did not end in 40 turns.");
}

interface Row {
  readonly source: string | readonly { path: string; source: string }[];
  readonly interrupt: Interrupt;
  readonly member: "edit" | "fail" | { readonly firstLoad: number };
  readonly operations?: readonly Operation[];
}

const ROOM_STARTS: Readonly<Record<Interrupt, string>> = {
  timer: "let t = timer async 1 s {\n    let later = timer async 10 s\n}",
  button: 'let b = showPermanentButton "Go" {\n    let later = timer async 10 s\n}',
  media:
    'let m = playAudio async "cue.mp3" {\n    at 1 s {\n        let later = timer async 10 s\n    }\n}',
};
const MAIN =
  'let t = timer async 1 s {\n    goto "room.tease"\n}\nplayAudio(file: "background.mp3", startAt: 1 s) {\n    at 9 s {\n        say "late", instant\n    }\n    at 10 s {\n        say "later", instant\n    }\n}\nexit\n';
const observe = (atMs: number, media: Extract<Operation, { kind: "observe" }>["media"] = []) =>
  ({ kind: "observe", atMs, media }) as const;
const RUN = { kind: "run" } as const;
const TO_ROOM: Readonly<Record<Interrupt, readonly Operation[]>> = {
  timer: [RUN, observe(1000), RUN, observe(2000), RUN, observe(5000)],
  button: [
    RUN,
    observe(1000),
    RUN,
    observe(2000),
    { kind: "press", buttonId: 1 },
    RUN,
    observe(5000),
  ],
  media: [
    RUN,
    observe(1000),
    RUN,
    { kind: "load", mediaId: 2, durationMs: 30_000 },
    RUN,
    observe(2000, [{ mediaId: 2, segment: 1, progressMs: 1000 }]),
    RUN,
    observe(5000),
  ],
};

const ROWS: Readonly<Record<string, Row>> = Object.fromEntries([
  ...(["edit", "fail"] as const).flatMap((member) =>
    INTERRUPTS.map(
      (interrupt) =>
        [
          `${member} × ${interrupt}`,
          { source: familySource(interrupt, BODIES.delay!), interrupt, member },
        ] as const,
    ),
  ),
  ...[5_000, 500].flatMap((firstLoad) =>
    INTERRUPTS.map(
      (interrupt) =>
        [
          `first load of ${firstLoad} ms × ${interrupt}`,
          {
            source: [
              { path: "main.tease", source: MAIN },
              {
                path: "room.tease",
                source: `${ROOM_STARTS[interrupt]}\nwait 4 s\nsay "room", instant\nexit\n`,
              },
            ],
            interrupt,
            member: { firstLoad },
            operations: TO_ROOM[interrupt],
          },
        ] as const,
    ),
  ),
  ...Object.entries(BODIES)
    .filter(([kind]) => kind !== "delay")
    .map(
      ([kind, body]) =>
        [
          `edit × a timer's block's ${kind}`,
          { source: familySource("timer", body), interrupt: "timer", member: "edit" },
        ] as const,
    ),
  ...Object.entries(ROOTS).map(
    ([kind, root]) =>
      [
        `edit × the root's ${kind}`,
        { source: familySource("timer", BODIES.delay!, root), interrupt: "timer", member: "edit" },
      ] as const,
  ),
]);

/**
 * Each row's play on from the member to its end in `signature`'s terms, first frozen from the interpreter, restored from
 * its checkpoint there, when generated code played alike before that engine's removal (#1695).
 */
const PLAYED_ON = frozenEntries<{
  readonly results: ReturnType<typeof signature>[];
  readonly end: string;
}>(
  "tests/runtime/chain/expected/settled-stops.json",
  Object.keys(ROWS),
  "node tools/test-runner/record-frozen.mjs dist/tests/runtime/chain/settled-stops.test.js, after a build",
);

function planOf(source: Row["source"]): InstructionPlan {
  if (typeof source === "string") return compileValidPlan(source);
  const result = compileProject(source);
  assert.deepEqual(result.diagnostics, []);
  return result.plan!;
}

for (const [name, row] of Object.entries(ROWS))
  test(`${name}: after the member at a stop an older action settled, the save, its restore and a fork play as the session, and as today's engine played on`, async () => {
    const plan = planOf(row.source);
    const build = await loadPlay(plan, generateJavaScript(plan));
    const generated = createFreshGeneratedSession(build, FRESH);
    const seen = { pressed: false, blockDone: false, loads: new Map<number, number>() };
    let reached = false;
    for (let turn = 0; turn < 200 && !reached; turn += 1) {
      const status = generated.view().status;
      if (status === "halted" || status === "failed") break;
      if (row.operations !== undefined && turn >= row.operations.length) break;
      const operation = row.operations?.[turn] ?? nextOperation(generated, row.interrupt, seen);
      const result = apply(generated, operation);
      if (signature(result).some(([kind, , text]) => kind === "say" && text === "block done"))
        seen.blockDone = true;
      reached = olderSettled(generated);
      if (operation.kind === "run" && !reached && generated.view().status === "running") break;
    }
    assert.ok(reached, "the play reaches a stop an older action settled");
    const media = (source: string) => {
      const action = generated
        .inspectState()
        .state.backgroundActions.find(
          (candidate) => candidate.kind === "media" && candidate.media.source === source,
        );
      return action?.kind === "media" ? action.media.mediaId : -1;
    };
    const member: Operation =
      row.member === "edit"
        ? { kind: "edit" }
        : row.member === "fail"
          ? { kind: "fail", mediaId: media("bg.mp3") }
          : { kind: "firstLoad", durationMs: row.member.firstLoad };
    const before = facts(generated).nextEventSequence;
    const outcome = apply(generated, member).outcome?.kind ?? "";
    assert.ok(["applied", "accepted"].includes(outcome), outcome);
    assert.ok(facts(generated).nextEventSequence > before, "the member appends");
    const save = generated.exportSave();
    const fork = generated.fork();
    // The reference is the session itself, played on once its save and fork are taken.
    const state = (session: Session) => () => session.inspectState().state;
    const whole = (result: Result) => result;
    const unsaved = playOn(generated, state(generated), whole);
    const restored = restoreGeneratedSession(build, save);
    assert.deepEqual(playOn(restored, state(restored), whole), unsaved, "restored");
    assert.deepEqual(playOn(fork, state(fork), whole), unsaved, "fork");
    PLAYED_ON.match(name, { results: unsaved.results.map(signature), end: unsaved.end });
  });
