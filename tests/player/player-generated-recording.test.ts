import assert from "node:assert/strict";
import baseTest from "node:test";

import type {
  GeneratedRecording,
  PlainData,
  RecordedEvents,
  RecordedInvocation,
  RecordedKind,
  RecordedResult,
} from "../../player/debug/generated-recording.js";
import {
  replayGeneratedRecording,
  type ReplayBuilds,
} from "../../player/debug/generated-replay.js";
import { loadBuildSource } from "../../player/engine-bridge/build-source.js";
import type { PlayerEvent } from "../../player/runtime/runtime-adapter.js";
import type { GeneratedPlayerRunner } from "../../player/runtime/generated-runner.js";
import { compileProject } from "../../src/compiler.js";
import type { RandomChoiceReceipt, RandomDecision, RandomOutcome } from "../../src/playback.js";
import { GeneratedRuntimeSession } from "../../src/runtime/chain/session.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { withValidationTestStatistics } from "../../src/validation-testing.js";
import { skipping } from "../helpers/core-refusals.js";
import { buildOfPlan } from "../helpers/player/generated-builds.js";

const test = skipping(baseTest, import.meta.url);

/*
 * The recording of a session of generated code, on its runner (#3040; its design, #3040 comment 54365): what each
 * command's ending keeps, where a recording starts again at its limits, and what its anchor holds; each replayed from
 * its anchor to the live save (`generated-replay.ts`). The Worker's side: `player-bridge-generated-recording.test.ts`.
 */

const OPTIONS = { seed: 7, wallClockMs: 0 };
const CALLS = 4096;
const LIMIT = 2 * 1024 * 1024;
const lines = (...parts: readonly string[]) => parts.join("\n");
const number = (value: number): RandomOutcome => ({ kind: "number", value });

/** `source`'s release and debug builds, `change` applied to each module. */
async function buildsOf(
  source: string,
  change: (module: string) => string = (module) => module,
): Promise<ReplayBuilds & { readonly debug: NonNullable<ReplayBuilds["debug"]> }> {
  const { plan, diagnostics } = compileProject([{ path: "main.tease", source }]);
  assert.ok(plan !== null, diagnostics[0]?.message);
  const load = (form: "release" | "debug") => {
    const source = buildOfPlan(plan, form);
    return loadBuildSource({ ...source, module: change(source.module) }, form);
  };
  return { release: await load("release"), debug: await load("debug") };
}

/** `module` with `say "<text>"`'s line throwing a `RangeError` instead. */
const throwingAt = (text: string) => (module: string) => {
  const planted = module.replace(`return "${text}";`, `throw new RangeError("${text}");`);
  assert.notEqual(planted, module, "the say is in the module");
  return planted;
};

function recordingOf(runner: GeneratedPlayerRunner): GeneratedRecording {
  const recording = runner.recording();
  assert.ok(recording !== null, "the runner records");
  return recording;
}

const kinds = (recording: GeneratedRecording) => recording.invocations.map(({ kind }) => kind);
const callsOf = (recording: GeneratedRecording) => recording.invocations.map(({ call }) => call);
function plain(value: unknown): PlainData {
  const data: PlainData = JSON.parse(JSON.stringify(value));
  return data;
}

/** Replays `recording` and checks it reaches `save`, with `events` when given. */
function assertReplaysTo(
  builds: ReplayBuilds,
  recording: GeneratedRecording,
  save: string,
  events?: readonly PlayerEvent[],
) {
  const verdict = replayGeneratedRecording(builds, recording);
  assert.ok(verdict.kind === "reproduced", JSON.stringify(verdict));
  assert.equal(verdict.end, save, "the replay reaches the live save");
  if (events !== undefined) assert.deepEqual(plain(verdict.events), plain(events));
}

/** `count` calls the engine keeps, each refused outside any pause (`unknownButton`), which change no state. */
function pressUnknown(runner: GeneratedPlayerRunner, count: number) {
  for (let n = 0; n < count; n++)
    assert.equal(runner.pressPermanentButton(999).outcome.kind, "unknownButton");
}

/** Pauses `runner`, a debug runner waiting before an author's draw due at `atMs`, at that draw; its id. */
function pauseAtDraw(runner: GeneratedPlayerRunner, atMs: number): number {
  runner.setRandomControl({});
  runner.observeTime(atMs);
  runner.run();
  const draw = runner.view().randomDraw;
  assert.ok(draw !== null, "the author's draw pauses");
  return draw.drawId;
}

const TWO_DRAWS = lines(
  "wait 1 s",
  "let x = randomInteger(1..=4)",
  "let y = randomInteger(1..=4)",
  'say "${x} ${y}", instant',
  "wait 20 s",
  "exit",
);

/** The runner's commands, each recorded as an invocation of its own kind. */
const RECORDED = [
  "run",
  "step",
  "stepToEvent",
  "runOn",
  "observeTime",
  "completeAction",
  "updateInteraction",
  "reportMediaLoad",
  "pressPermanentButton",
  "applyExternalStorageEdit",
  "recordContinueCapture",
  "setDebugMode",
  "resumeRandomDraw",
] as const satisfies readonly RecordedKind[];

/** The runner's other members, each with why it is no invocation: one in neither table fails the type check. */
const UNRECORDED: Readonly<
  Record<Exclude<keyof GeneratedPlayerRunner, (typeof RECORDED)[number]> | "constructor", string>
> = {
  constructor: "makes the runner",
  programFacts: "reads the build",
  debug: "reads the build",
  deliverTrace: "sets where the trace goes; no state",
  setRandomControl: "sets the control the next commands record",
  answeredBy: "sets the input the next answers record",
  fork: "carries the recording on (`branch`)",
  forkInto: "carries the recording on, recording the switch into the debug form as `intoDebugForm`",
  beginRecording: "begins the recording",
  recording: "reads the recording",
  exportSave: "reads",
  view: "reads",
  statementStop: "reads",
  eventStop: "reads",
  stepping: "reads",
  standing: "reads",
  stageProjection: "reads",
  mediaPlaybackProjection: "reads",
  permanentButtonProjection: "reads",
  callStack: "reads",
  temporalPresentation: "reads",
  answerPresentation: "reads",
  debugVariables: "reads",
  missingNames: "reads",
};

test("every runner member records its command as an invocation of its kind, or names why it is none", async () => {
  const { release } = await buildsOf("exit");
  const runner = release.fresh(OPTIONS);
  assert.deepEqual(Reflect.ownKeys(runner), [], "a runner holds no member of its own");
  const prototype: object = Object.getPrototypeOf(runner);
  const members = Reflect.ownKeys(prototype).filter(
    (name) => typeof name !== "string" || !Object.hasOwn(UNRECORDED, name),
  );
  assert.deepEqual(members.sort(), [...RECORDED].sort(), "a new member is classified here");
  for (const name of members)
    assert.match(
      String(Object.getOwnPropertyDescriptor(prototype, name)?.value),
      new RegExp(`#record\\("${String(name)}"`, "u"),
      `${String(name)} records itself`,
    );
});

test("a recorded session plays as an unrecorded one, and its recording replays to the live save after the answer and at the end", async () => {
  const builds = await buildsOf(
    lines(
      'say "a", instant',
      'let n = askText "Name?"',
      'timer async 500 ms { say "tick", instant }',
      "wait 1 s",
      "let x = randomInteger(1..=4)",
      "let y = randomInteger(1..=4)",
      'say "${n} ${x} ${y}", instant',
      "wait 1 s",
      "exit",
    ),
  );
  const recorded = builds.release.fresh(OPTIONS);
  const unrecorded = builds.release.fresh(OPTIONS);
  recorded.beginRecording();
  const answer = (runner: GeneratedPlayerRunner) => {
    const action = runner.view().foregroundAction;
    assert.ok(action !== null);
    return runner.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: "text",
      payload: { kind: "submittedText", submittedText: "Ann" },
    });
  };
  const commands: readonly ((runner: GeneratedPlayerRunner) => {
    readonly events: readonly PlayerEvent[];
  })[] = [
    (runner) => runner.run(),
    answer,
    (runner) => runner.run(),
    (runner) => runner.observeTime(500),
    (runner) => runner.run(),
    (runner) => {
      let decided = 0;
      runner.setRandomControl({
        decide: (): RandomDecision =>
          decided++ === 0 ? { kind: "choose", outcome: number(3) } : { kind: "natural" },
      });
      return runner.observeTime(1_000);
    },
    (runner) => runner.run(),
    (runner) => runner.observeTime(2_000),
    (runner) => runner.run(),
  ];
  const events: PlayerEvent[] = [];
  for (const [index, command] of commands.entries()) {
    const kept = command(recorded);
    const plainRun = command(unrecorded);
    assert.deepEqual(plain(kept), plain(plainRun), "the command gave the same");
    assert.equal(recorded.exportSave(), unrecorded.exportSave(), "the same state");
    for (const event of kept.events) events.push(event);
    if (command === answer || index === commands.length - 1)
      assertReplaysTo(builds, recordingOf(recorded), recorded.exportSave(), events);
  }
  assert.equal(recorded.view().status, "halted");
  const recording = recordingOf(recorded);
  assert.deepEqual(
    recording.invocations.flatMap(({ control }) =>
      control === null ? [] : control.decisions.map(({ decision }) => decision),
    ),
    [{ kind: "choose", outcome: number(3) }, { kind: "natural" }],
    "the decisions the engine took",
  );
  assert.equal(recording.invocations[1]!.input, null, "no answer input was given");
});

test("a call that pauses owns its draw across the switch into the debug form, and its resolution extends it", async () => {
  const builds = await buildsOf(
    lines("let t = timer(duration: (1..=3) s, async: true, repeat: true)", "wait 20 s", "exit"),
  );
  const runner = builds.release.fresh(OPTIONS);
  runner.beginRecording();
  runner.run();
  runner.setRandomControl({ decide: () => ({ kind: "suspend" }) });
  runner.observeTime(4_000);
  const draw = runner.view().randomDraw;
  assert.ok(draw?.kind === "timerRepeat", "a timer round's draw in the catch-up pauses");
  const fork = builds.debug.forkFrom(runner);
  // A resolution the engine refuses is no invocation.
  assert.equal(
    fork.resumeRandomDraw({ drawId: draw.drawId + 1, outcome: "natural" }).outcome.kind,
    "staleDraw",
  );
  assert.equal(
    fork.resumeRandomDraw({ drawId: draw.drawId, outcome: "natural" }).outcome.kind,
    "resolved",
  );
  const recording = recordingOf(fork);
  assert.deepEqual(kinds(recording), ["run", "observeTime", "intoDebugForm", "resumeRandomDraw"]);
  assert.deepEqual(callsOf(recording), [1, 2, 3, 2], "the resolution is the observation's call");
  assertReplaysTo(builds, recording, fork.exportSave());
});

test("a recording begun with Step armed keeps it, and its replay stops where the live run stopped", async () => {
  const builds = await buildsOf(lines("wait 1 s", 'say "after", instant', "exit"));
  const runner = builds.debug.fresh(OPTIONS);
  runner.run();
  runner.step();
  assert.equal(runner.stepping(), true);
  runner.beginRecording();
  const observed = runner.observeTime(1_000);
  assert.deepEqual(runner.run().events, [], "the armed Step stops before the say");
  const recording = recordingOf(runner);
  assert.deepEqual(recording.anchor && [recording.anchor.form, recording.anchor.stepping], [
    "debug",
    true,
  ]);
  assertReplaysTo(builds, recording, runner.exportSave(), observed.events);
});

test("a control's filter is recorded as the engine read it, before a decision that changes it, on a run and a resolution", async () => {
  const builds = await buildsOf(
    lines(
      "wait 1 s",
      "let x = randomInteger(1..=4) + randomInteger(1..=4)",
      "say x, instant",
      "wait 10 s",
      "exit",
    ),
  );
  for (const command of ["run", "resumeRandomDraw"] as const) {
    const play = (recorded: boolean) => {
      const runner = builds.debug.fresh(OPTIONS);
      if (recorded) runner.beginRecording();
      runner.run();
      const drawId =
        command === "run" ? (runner.observeTime(1_000), null) : pauseAtDraw(runner, 1_000);
      const filterKinds: "randomInteger"[] = ["randomInteger"];
      let decisions = 0;
      runner.setRandomControl({
        filter: { kinds: filterKinds },
        decide: () => {
          decisions++;
          filterKinds.length = 0;
          return { kind: "choose", outcome: number(4) };
        },
      });
      const result =
        drawId === null ? runner.run() : runner.resumeRandomDraw({ drawId, outcome: "natural" });
      return { runner, result: plain(result), save: runner.exportSave(), decisions };
    };
    const bare = play(false);
    const recorded = play(true);
    assert.deepEqual([recorded.result, recorded.save], [bare.result, bare.save], command);
    assert.equal(recorded.decisions, command === "run" ? 2 : 1, command);
    const recording = recordingOf(recorded.runner);
    assert.deepEqual(
      recording.invocations.at(-1)!.control?.filter,
      { kinds: ["randomInteger"] },
      command,
    );
    assertReplaysTo(builds, recording, recorded.save);
  }
});

test("at the call limit, a call the paused draw refuses changes nothing, its resolution extends its call, and the next call starts the recording again", async () => {
  const builds = await buildsOf(TWO_DRAWS);
  const runner = builds.debug.fresh(OPTIONS);
  runner.beginRecording();
  runner.run();
  pressUnknown(runner, CALLS - 3);
  const drawId = pauseAtDraw(runner, 1_000);
  const full = recordingOf(runner);
  assert.equal(full.calls, CALLS);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  // Each refused as at an unrecorded copy of the paused session: no value read, copied or saved beyond the engine's.
  const unrecorded = builds.debug.restore(runner.exportSave());
  // Under a control whose filter a refused call must not copy.
  const { site } = runner.view().randomDraw!;
  const filtered = { filter: { sites: Array.from({ length: 64 }, () => site) } };
  for (const on of [runner, unrecorded]) on.setRandomControl(filtered);
  const refused: readonly [
    string,
    (on: GeneratedPlayerRunner) => { readonly outcome: { readonly kind: string } },
  ][] = [
    ["randomDrawPending", (on) => on.observeTime(1_001)],
    ["invalidPayload", (on) => on.updateInteraction(cyclic)],
    // A list of data larger than the recording keeps.
    [
      "randomDrawPending",
      (on) => on.pressPermanentButton(Array.from({ length: 2 * 1024 * 1024 }, () => 5)),
    ],
    ["staleDraw", (on) => on.resumeRandomDraw({ drawId: drawId + 1, outcome: "natural" })],
    ["invalidOutcome", (on) => on.resumeRandomDraw({ drawId, outcome: number(9) })],
    // A resolution the engine takes under a control naming no site of the plan, which its options check refuses.
    [
      "TypeError",
      (on) => {
        on.setRandomControl({ filter: { sites: ["main.tease:99:1"] } });
        try {
          return on.resumeRandomDraw({ drawId, outcome: "natural" });
        } finally {
          on.setRandomControl(filtered);
        }
      },
    ],
  ];
  const work = (
    on: GeneratedPlayerRunner,
    call: (on: GeneratedPlayerRunner) => { readonly outcome: { readonly kind: string } },
  ) => {
    const counts = { clones: 0, saves: 0 };
    const { structuredClone } = globalThis;
    const save = Object.getOwnPropertyDescriptor(GeneratedRuntimeSession.prototype, "exportSave")!;
    globalThis.structuredClone = (value, options) => {
      counts.clones++;
      return structuredClone(value, options);
    };
    Object.defineProperty(GeneratedRuntimeSession.prototype, "exportSave", {
      ...save,
      value(this: GeneratedRuntimeSession) {
        counts.saves++;
        return save.value.call(this);
      },
    });
    try {
      return withValidationTestStatistics((finish) => ({
        kind: kindOf(() => call(on).outcome.kind),
        visits: finish().counts.externalCaptureVisits ?? 0,
        ...counts,
      }));
    } finally {
      globalThis.structuredClone = structuredClone;
      Object.defineProperty(GeneratedRuntimeSession.prototype, "exportSave", save);
    }
  };
  for (const [kind, call] of refused) {
    const recorded = work(runner, call);
    assert.equal(recorded.kind, kind);
    assert.deepEqual(recorded, work(unrecorded, call), kind);
  }
  assert.deepEqual(recordingOf(runner), full, "the refused calls left the recording as it was");
  runner.setRandomControl(null);
  runner.resumeRandomDraw({ drawId, outcome: number(2) });
  const extended = recordingOf(runner);
  assert.deepEqual(
    [
      extended.anchor,
      extended.calls,
      extended.invocations.length,
      extended.invocations.at(-1)!.call,
    ],
    [full.anchor, CALLS, CALLS + 1, CALLS],
  );
  const before = runner.exportSave();
  pressUnknown(runner, 1);
  const again = recordingOf(runner);
  assert.deepEqual(
    [again.epoch, again.anchor?.save, kinds(again), again.calls],
    [full.epoch, before, ["pressPermanentButton"], 1],
  );
  assertReplaysTo(builds, again, runner.exportSave());
});

/** What `recording`'s invocations keep, as the recorder charges it: each one's arguments, inputs and result as JSON. */
const charged = (recording: GeneratedRecording) =>
  recording.invocations.reduce(
    (sum, { args, seq: _seq, call: _call, ...kept }) =>
      sum + JSON.stringify(args).length + JSON.stringify(kept).length,
    0,
  );

/** Fills `runner`'s recording to `room` code units short of the limit, with refused media reports of a fixed result. */
function fillTo(runner: GeneratedPlayerRunner, room: number) {
  const before = charged(recordingOf(runner));
  runner.reportMediaLoad(999, { kind: "failed", data: "" });
  const empty = charged(recordingOf(runner)) - before;
  const size = LIMIT - charged(recordingOf(runner)) - empty - room;
  runner.reportMediaLoad(999, { kind: "failed", data: "x".repeat(size) });
  assert.equal(charged(recordingOf(runner)), LIMIT - room, "filled");
}

test("a resolution whose arguments pass the limit starts the recording again at its pause, as a call of its own; one whose result alone passes it, at the pause after it", async () => {
  const builds = await buildsOf(TWO_DRAWS);
  /** A runner paused at the first draw, past a refused media report whose data is `size` code units. */
  const paused = (size: number) => {
    const runner = builds.debug.fresh(OPTIONS);
    runner.beginRecording();
    runner.run();
    runner.reportMediaLoad(999, { kind: "failed", data: "x".repeat(size) });
    return { runner, drawId: pauseAtDraw(runner, 1_000) };
  };
  const probe = paused(0);
  const request = { drawId: probe.drawId, outcome: "natural" } as const;
  const room = LIMIT - charged(recordingOf(probe.runner)) - JSON.stringify([request]).length;
  // Arguments one code unit past the limit: the state before the call is saved, and the recording starts again there.
  const past = paused(room + 1);
  assert.equal(charged(recordingOf(past.runner)), LIMIT - JSON.stringify([request]).length + 1);
  const before = past.runner.exportSave();
  past.runner.resumeRandomDraw(request);
  const again = recordingOf(past.runner);
  assert.deepEqual(
    [again.anchor, kinds(again), again.calls, again.complete],
    [{ save: before, form: "debug", stepping: false }, ["resumeRandomDraw"], 1, true],
  );
  assertReplaysTo(builds, again, past.runner.exportSave());
  // Arguments that fit, and a result that passes the limit: no state before the call was saved, so the recording
  // starts again after it, at the second draw's pause, which no call of it owns.
  const within = paused(room);
  within.runner.resumeRandomDraw(request);
  const after = within.runner.exportSave();
  const empty = recordingOf(within.runner);
  assert.deepEqual(
    [empty.anchor, empty.invocations, empty.calls, empty.end, empty.complete],
    [{ save: after, form: "debug", stepping: false }, [], 0, after, true],
  );
  assertReplaysTo(builds, empty, after, []);
  const second = within.runner.view().randomDraw!.drawId;
  within.runner.resumeRandomDraw({ drawId: second, outcome: "natural" });
  const resolved = recordingOf(within.runner);
  assert.deepEqual([kinds(resolved), callsOf(resolved)], [["resumeRandomDraw"], [1]]);
  assertReplaysTo(builds, resolved, within.runner.exportSave());
});

test("past the limit with no save staged before a call, the recording starts again after it, as the unrecorded session stands, in its form and with Step as it left it; at a pause there, refused resolutions do nothing and the next accepted one is a call of its own", async () => {
  const builds = await buildsOf(TWO_DRAWS);
  // `observeTime(1_000)` charges 10 code units of arguments and more beside them: the call past the limit.
  for (const [form, armed] of [
    ["release", false],
    ["debug", true],
  ] as const) {
    const build = builds[form];
    const runner = build.fresh(OPTIONS);
    const twin = build.fresh(OPTIONS);
    runner.beginRecording();
    for (const each of [runner, twin]) {
      each.run();
      if (armed) each.step();
    }
    fillTo(runner, 10);
    // The fill's reports are refused and change nothing, so the twin plays without them.
    const observed = runner.observeTime(1_000);
    assert.deepEqual(plain(observed), plain(twin.observeTime(1_000)), form);
    const after = runner.exportSave();
    const empty = recordingOf(runner);
    assert.deepEqual(
      [empty.anchor, empty.invocations, empty.complete],
      [{ save: after, form, stepping: armed }, [], true],
      form,
    );
    const ran = runner.run();
    assert.deepEqual(plain(ran), plain(twin.run()), form);
    assert.equal(runner.exportSave(), twin.exportSave(), `${form}: the same state as unrecorded`);
    assertReplaysTo(builds, recordingOf(runner), runner.exportSave(), ran.events);
  }
  // The run past the limit pauses at the first draw: the recording starts again at that pause, owned by no call.
  const runner = builds.debug.fresh(OPTIONS);
  runner.beginRecording();
  runner.run();
  runner.setRandomControl({});
  runner.observeTime(1_000);
  fillTo(runner, 10);
  runner.run();
  const draw = runner.view().randomDraw;
  assert.ok(draw !== null, "the run pauses");
  const atPause = recordingOf(runner);
  assert.deepEqual([atPause.invocations, atPause.anchor?.save], [[], runner.exportSave()]);
  assert.equal(
    runner.resumeRandomDraw({ drawId: draw.drawId + 1, outcome: "natural" }).outcome.kind,
    "staleDraw",
  );
  assert.deepEqual(recordingOf(runner), atPause, "a refused resolution is no invocation");
  runner.resumeRandomDraw({ drawId: draw.drawId, outcome: number(2) });
  runner.resumeRandomDraw({ drawId: runner.view().randomDraw!.drawId, outcome: "natural" });
  const resolved = recordingOf(runner);
  assert.deepEqual(
    [kinds(resolved), callsOf(resolved)],
    [
      ["resumeRandomDraw", "resumeRandomDraw"],
      [1, 1],
    ],
  );
  assertReplaysTo(builds, resolved, runner.exportSave());
});

test("past the limit with no save staged before a call: a language failure starts the recording again at the failed save, incomplete; a throw ends it incomplete after the calls before; a refused save after the call, or a decision it could not copy, freezes it", async () => {
  const reasonOf = (recording: GeneratedRecording) => [
    recording.endsBy,
    recording.complete,
    recording.end,
    recording.reason,
  ];
  // A failure: the failed save is the new anchor and the end; the invocation that reached it is not kept.
  const failing = await buildsOf(
    lines(
      "wait 1 s",
      "let x = randomInteger(1..=4)",
      "let xs = [1]",
      'say "${xs[x + 3]}", instant',
      "exit",
    ),
  );
  const fails = failing.debug.fresh(OPTIONS);
  fails.beginRecording();
  fails.run();
  fails.observeTime(1_000);
  fillTo(fails, 10);
  fails.run();
  assert.equal(fails.view().status, "failed");
  const failedSave = fails.exportSave();
  const failed = recordingOf(fails);
  assert.deepEqual(
    [failed.anchor?.save, failed.invocations, ...reasonOf(failed)],
    [
      failedSave,
      [],
      "failed",
      false,
      failedSave,
      "The invocation that failed was larger than the recording keeps.",
    ],
  );
  // A throw: the session ended, so no state after it can be saved.
  const throwing = await buildsOf(TWO_DRAWS);
  const throws = throwing.release.fresh(OPTIONS);
  throws.beginRecording();
  throws.run();
  throws.observeTime(1_000);
  throws.setRandomControl({ decide: () => ({ kind: "suspend" }) });
  fillTo(throws, 10);
  const beforeThrow = recordingOf(throws).invocations;
  assert.throws(() => throws.run(), { name: "RandomSuspendUnsupported" });
  const thrown = recordingOf(throws);
  assert.deepEqual(
    [thrown.invocations, ...reasonOf(thrown)],
    [
      beforeThrow,
      "thrown",
      false,
      null,
      "The invocation that threw was larger than the recording keeps.",
    ],
  );
  // A save refused after the call: the calls before stay, and nothing after them.
  const refusing = await buildsOf(TWO_DRAWS);
  const refuses = refusing.release.fresh(OPTIONS);
  refuses.beginRecording();
  refuses.run();
  fillTo(refuses, 10);
  const beforeRefusal = recordingOf(refuses).invocations;
  unsaved(refuses).observeTime(1_000);
  const refused = recordingOf(refuses);
  assert.deepEqual(
    [refused.invocations, ...reasonOf(refused)],
    [
      beforeRefusal,
      "skipped",
      false,
      null,
      "The state after a call larger than the recording keeps cannot be saved: This save is refused.",
    ],
  );
  // A decision it cannot copy (no JSON number), which the engine refuses and pauses at: no exact record, so no restart.
  const copying = await buildsOf(TWO_DRAWS);
  const uncopied = copying.debug.fresh(OPTIONS);
  uncopied.beginRecording();
  uncopied.run();
  uncopied.observeTime(1_000);
  uncopied.setRandomControl({ decide: () => ({ kind: "choose", outcome: number(Number.NaN) }) });
  fillTo(uncopied, 10);
  const beforeUncopied = recordingOf(uncopied).invocations;
  uncopied.run();
  assert.ok(uncopied.view().randomDraw !== null, "the engine refuses the decision and pauses");
  const notCopied = recordingOf(uncopied);
  assert.deepEqual(
    [notCopied.invocations, ...reasonOf(notCopied)],
    [beforeUncopied, "skipped", false, null, "A random decision could not be copied exactly."],
  );
  for (const [builds, recording] of [
    [failing, failed],
    [throwing, thrown],
    [refusing, refused],
    [copying, notCopied],
  ] as const)
    assert.equal(replayGeneratedRecording(builds, recording).kind, "incomplete");
});

test("a recording that starts again at the switch into the debug form begins before it, in the release form; one after it, in the debug form with Step armed, or at a draw still pending, whose next resolution is a call of its own; a command refused before it runs is no call", async () => {
  const builds = await buildsOf(lines("wait 1 s", 'say "after", instant', "wait 20 s", "exit"));
  // The switch is the call past the limit.
  const release = builds.release.fresh(OPTIONS);
  release.beginRecording();
  release.run();
  pressUnknown(release, CALLS - 1);
  // Step, which a release build refuses before it runs.
  assert.throws(() => release.step(), TypeError);
  assert.equal(recordingOf(release).calls, CALLS);
  const before = release.exportSave();
  const switched = builds.debug.forkFrom(release);
  switched.observeTime(1_000);
  switched.run();
  const atSwitch = recordingOf(switched);
  assert.deepEqual(
    [atSwitch.anchor, kinds(atSwitch)],
    [{ save: before, form: "release", stepping: false }, ["intoDebugForm", "observeTime", "run"]],
  );
  assertReplaysTo(builds, atSwitch, switched.exportSave());
  // Step armed after the switch; the observation is the call past the limit.
  const other = builds.release.fresh(OPTIONS);
  other.beginRecording();
  other.run();
  pressUnknown(other, CALLS - 3);
  const debug = builds.debug.forkFrom(other);
  debug.step();
  const armed = debug.exportSave();
  const observed = debug.observeTime(1_000);
  assert.deepEqual(debug.run().events, []);
  const after = recordingOf(debug);
  assert.deepEqual(
    [after.anchor, kinds(after)],
    [{ save: armed, form: "debug", stepping: true }, ["observeTime", "run"]],
  );
  assertReplaysTo(builds, after, debug.exportSave(), observed.events);
  // The switch past the limit at a release timer's draw, the save before it refused once: the recording starts again
  // after it, the draw still pending and owned by no call, so its resolution is call 1 (round 9's witness).
  const timers = await buildsOf(
    lines("let t = timer(duration: (1..=3) s, async: true, repeat: true)", "wait 20 s", "exit"),
  );
  const paused = timers.release.fresh(OPTIONS);
  paused.beginRecording();
  paused.run();
  pressUnknown(paused, CALLS - 2);
  paused.setRandomControl({ decide: () => ({ kind: "suspend" }) });
  paused.observeTime(4_000);
  const draw = paused.view().randomDraw!;
  assert.equal(recordingOf(paused).calls, CALLS);
  const save = paused.exportSave.bind(paused);
  let refusals = 0;
  Object.defineProperty(paused, "exportSave", {
    value: () => {
      if (refusals++ === 0) throw new Error("This save is refused.");
      return save();
    },
  });
  const resumed = timers.debug.forkFrom(paused);
  assert.equal(refusals, 1);
  assert.equal(resumed.view().randomDraw?.drawId, draw.drawId);
  resumed.setRandomControl(null);
  assert.equal(
    resumed.resumeRandomDraw({ drawId: draw.drawId, outcome: "natural" }).outcome.kind,
    "resolved",
  );
  const resolved = recordingOf(resumed);
  assert.deepEqual(
    [resolved.anchor?.form, resolved.calls, resolved.invocations.map((i) => [i.kind, i.call])],
    ["debug", 1, [["resumeRandomDraw", 1]]],
  );
  assertReplaysTo(timers, resolved, resumed.exportSave());
});

test("a size refusal while the recorder copies a call's arguments, a decision, a filter or an answer's outcome starts the recording again after that call, as the unrecorded session stands", async (t) => {
  const builds = await buildsOf(
    lines('let n = askText "Name?"', 'say "${n}", instant', "wait 10 s", "exit"),
  );
  const draws = await buildsOf(lines("let x = randomInteger(1..=4)", "wait 10 s", "exit"));
  const answerOf = (runner: GeneratedPlayerRunner) => {
    runner.run();
    const action = runner.view().foregroundAction!;
    return runner.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: "text",
      payload: { kind: "submittedText", submittedText: "Ann" },
    });
  };
  const stringify = JSON.stringify;
  const startsWith = (prefix: string) => (value: { readonly kind?: unknown }) =>
    stringify(value).startsWith(prefix);
  const chosen = (runner: GeneratedPlayerRunner) => {
    runner.setRandomControl({
      filter: { kinds: ["randomInteger"] },
      decide: () => ({ kind: "choose", outcome: number(2) }),
    });
    return runner.run();
  };
  /** Plays `play`, recorded and not, the native string-length refusal given to the recorder's one JSON `refused` names. */
  const played = (
    refused: (value: { readonly kind?: unknown }) => boolean,
    play: (runner: GeneratedPlayerRunner) => object,
    fresh = () => builds.release.fresh(OPTIONS),
  ) => {
    const runner = fresh();
    const twin = fresh();
    runner.beginRecording();
    let refusals = 0;
    const native = t.mock.method(
      JSON,
      "stringify",
      (value: { readonly kind?: unknown }, ...rest: never[]) => {
        if (typeof value === "object" && value !== null && refused(value)) {
          refusals++;
          throw new RangeError("Invalid string length");
        }
        return stringify(value, ...rest);
      },
    );
    let result: object;
    try {
      result = play(runner);
    } finally {
      native.mock.restore();
    }
    assert.equal(refusals, 1);
    assert.deepEqual(plain(result), plain(play(twin)));
    const after = runner.exportSave();
    assert.equal(after, twin.exportSave(), "the same state as unrecorded");
    const recording = recordingOf(runner);
    assert.deepEqual(
      [recording.anchor?.save, recording.invocations, recording.complete],
      [after, [], true],
    );
  };
  played((value) => value.kind === "completed", answerOf);
  played(startsWith('[{"actionId"'), answerOf);
  played(startsWith('[{"kind":"choose"'), chosen, () => draws.debug.fresh(OPTIONS));
  played(startsWith('[{"kinds"'), chosen, () => draws.debug.fresh(OPTIONS));
});

test("the recorder writes no JSON of a call past the limit, its arguments or its outcome, before it starts the recording again after it", async (t) => {
  const budget = 2 * 1024 * 1024;
  const stringify = JSON.stringify;
  /** Plays `play` recorded, and unrecorded then saved, counting the JSON longer than `budget` each writes. */
  const longWrites = (builds: ReplayBuilds, play: (runner: GeneratedPlayerRunner) => void) => {
    const counted = (act: () => void) => {
      let count = 0;
      const native = t.mock.method(JSON, "stringify", (value: unknown, ...rest: never[]) => {
        const json = stringify(value, ...rest);
        if (typeof json === "string" && json.length > budget) count++;
        return json;
      });
      try {
        act();
      } finally {
        native.mock.restore();
      }
      return count;
    };
    const fresh = () => builds.release.fresh({ ...OPTIONS, persistentScriptStorage: true });
    const runner = fresh();
    const twin = fresh();
    runner.beginRecording();
    const recorded = counted(() => play(runner));
    const bare = counted(() => {
      play(twin);
      twin.exportSave();
    });
    const after = runner.exportSave();
    assert.equal(after, twin.exportSave());
    const recording = recordingOf(runner);
    assert.deepEqual(
      [recording.anchor?.save, recording.invocations, recording.complete],
      [after, [], true],
    );
    return [recorded, bare];
  };
  // A storage write whose key, and so its outcome, is longer than the recording keeps.
  const stored = await buildsOf(
    lines(
      'let key = "a"',
      "for i in 1..=21 {",
      "  key = key + key",
      "}",
      "save 1 as key",
      "wait 10 s",
      "exit",
    ),
  );
  const [storedRecorded, storedBare] = longWrites(stored, (runner) => {
    runner.run();
    const action = runner.view().foregroundAction!;
    runner.completeAction({
      actionId: action.actionId,
      actionKind: "storageWrite",
      payload: { kind: "stored" },
    });
  });
  assert.equal(storedRecorded, storedBare, "a storage write");
  // An answer whose arguments alone are longer than the recording keeps.
  const asked = await buildsOf(lines('let n = askText "Name?"', "wait 10 s", "exit"));
  const [askedRecorded, askedBare] = longWrites(asked, (runner) => {
    runner.run();
    const action = runner.view().foregroundAction!;
    runner.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: "text",
      payload: { kind: "submittedText", submittedText: "x".repeat(budget) },
    });
  });
  assert.equal(askedRecorded, askedBare, "a long answer");
});

test("a call whose decisions alone pass what a recording keeps stops copying them there, and the recording starts again after it", async () => {
  /** The validation visits that recording a run of `draws` chosen draws adds beyond the same run unrecorded. */
  const copiedBeyond = async (draws: number) => {
    const builds = await buildsOf(
      lines(`for i in 1..=${draws} {`, "  let n = randomInteger(1..=3)", "}", "wait 10 s", "exit"),
    );
    const played = (recorded: boolean) => {
      const runner = builds.debug.fresh(OPTIONS);
      if (recorded) runner.beginRecording();
      runner.setRandomControl({ decide: () => ({ kind: "choose", outcome: number(2) }) });
      const visits = withValidationTestStatistics((finish) => {
        runner.run();
        return finish().counts.externalCaptureVisits ?? 0;
      });
      return { runner, visits };
    };
    const recorded = played(true);
    const recording = recordingOf(recorded.runner);
    assert.deepEqual(
      [recording.anchor?.save, recording.invocations, recording.complete],
      [recorded.runner.exportSave(), [], true],
    );
    return recorded.visits - played(false).visits;
  };
  // About 30,000 decisions pass 2 Mi code units: twice the draws past them copy nothing more.
  assert.equal(await copiedBeyond(90_000), await copiedBeyond(45_000));
});

test("arguments the recording cannot copy freeze it incomplete at the state before that call; arguments larger than it keeps start it again after the call", async () => {
  const builds = await buildsOf(lines("wait 20 s", "exit"));
  const large = builds.release.fresh(OPTIONS);
  large.beginRecording();
  large.run();
  assert.equal(
    large.pressPermanentButton("x".repeat(2 * 1024 * 1024)).outcome.kind,
    "invalidPayload",
  );
  const afterLarge = large.exportSave();
  large.observeTime(1_000);
  const again = recordingOf(large);
  assert.deepEqual(
    [again.anchor?.save, kinds(again), again.complete],
    [afterLarge, ["observeTime"], true],
  );
  assertReplaysTo(builds, again, large.exportSave());
  // At the call limit: the time is no JSON number.
  const uncopyable = builds.release.fresh(OPTIONS);
  uncopyable.beginRecording();
  uncopyable.run();
  pressUnknown(uncopyable, CALLS - 1);
  const beforeUncopyable = uncopyable.exportSave();
  assert.equal(uncopyable.observeTime(Number.NaN).outcome.kind, "invalidObservation");
  uncopyable.observeTime(1_000);
  const recording = recordingOf(uncopyable);
  assert.deepEqual(
    [recording.endsBy, recording.complete, recording.end, recording.calls, recording.reason],
    ["skipped", false, beforeUncopyable, CALLS, "A call's arguments could not be copied exactly."],
  );
  assert.equal(replayGeneratedRecording(builds, recording).kind, "incomplete");
});

test("a resolution that throws freezes the recording at it, as a further invocation of the call that paused, and the replay ends before it", async () => {
  const builds = await buildsOf(
    lines("wait 1 s", "let x = randomInteger(1..=4)", 'say "boom", instant', "exit"),
    throwingAt("boom"),
  );
  const runner = builds.debug.fresh(OPTIONS);
  runner.beginRecording();
  runner.run();
  const drawId = pauseAtDraw(runner, 1_000);
  const before = runner.exportSave();
  assert.throws(() => runner.resumeRandomDraw({ drawId, outcome: "natural" }), RangeError);
  const recording = recordingOf(runner);
  assert.deepEqual(callsOf(recording), [1, 2, 3, 3]);
  assert.deepEqual(
    [recording.endsBy, recording.complete, recording.invocations.at(-1)!.result],
    ["thrown", true, { kind: "thrown", name: "RangeError", status: "running" }],
  );
  assertReplaysTo(builds, recording, before);
  assertReplaysTo(builds, { ...recording, end: before }, before);
  assert.equal(replayGeneratedRecording(unsavable(builds), recording).kind, "incomplete");
  assertChangesNotReproduced(builds, recording, before);
});

test("a chosen draw and a decision that ends the run in a named throw are both recorded, and replayed as decided", async () => {
  const builds = await buildsOf(TWO_DRAWS);
  const runner = builds.release.fresh(OPTIONS);
  runner.beginRecording();
  runner.run();
  runner.observeTime(1_000);
  let decided = 0;
  // The release form offers no pause at an author's draw: `suspend` there ends the session.
  runner.setRandomControl({
    decide: () => (decided++ === 0 ? { kind: "choose", outcome: number(4) } : { kind: "suspend" }),
  });
  const before = runner.exportSave();
  assert.throws(() => runner.run(), { name: "RandomSuspendUnsupported" });
  const recording = recordingOf(runner);
  const last = recording.invocations.at(-1)!;
  assert.deepEqual(
    last.control?.decisions.map(({ decision }) => decision),
    [{ kind: "choose", outcome: number(4) }, { kind: "suspend" }],
  );
  assert.deepEqual(last.result, {
    kind: "thrown",
    name: "RandomSuspendUnsupported",
    status: "running",
  });
  assertReplaysTo(builds, recording, before);
});

test("a language failure a resolution reaches freezes the recording at the failed state", async () => {
  const builds = await buildsOf(
    lines(
      "wait 1 s",
      "let x = randomInteger(1..=4)",
      "let xs = [1]",
      'say "${xs[x + 3]}", instant',
      "exit",
    ),
  );
  const runner = builds.debug.fresh(OPTIONS);
  runner.beginRecording();
  runner.run();
  const drawId = pauseAtDraw(runner, 1_000);
  runner.resumeRandomDraw({ drawId, outcome: "natural" });
  assert.equal(runner.view().status, "failed");
  const failed = runner.exportSave();
  runner.observeTime(5_000);
  const recording = recordingOf(runner);
  assert.deepEqual(
    [recording.endsBy, recording.complete, recording.end, kinds(recording).at(-1)],
    ["failed", true, failed, "resumeRandomDraw"],
  );
  assertReplaysTo(builds, recording, failed);
  assertChangesNotReproduced(builds, recording, failed);
});

test("a replay that cannot restore its anchor or save its end says so", async () => {
  const builds = await buildsOf(
    lines("let t = timer(duration: (1..=3) s, async: true, repeat: true)", "wait 20 s", "exit"),
  );
  const runner = builds.release.fresh(OPTIONS);
  runner.beginRecording();
  runner.run();
  runner.setRandomControl({ decide: () => ({ kind: "suspend" }) });
  runner.observeTime(4_000);
  const drawId = runner.view().randomDraw!.drawId;
  const fork = builds.debug.forkFrom(runner);
  fork.resumeRandomDraw({ drawId, outcome: "natural" });
  const recording = recordingOf(fork);
  assertReplaysTo(builds, recording, fork.exportSave());
  const verdict = (changed: GeneratedRecording, of = builds) =>
    replayGeneratedRecording(of, changed).kind;
  const other = await buildsOf(lines("wait 20 s", "exit"));
  assert.equal(verdict(recording, { release: other.release, debug: builds.debug }), "incomplete");
  assert.equal(verdict(recording, unsavable(builds)), "incomplete");
});

/** A change of each field of `T`, typed by them so that a field added later is listed; `undefined` for none checked. */
type Changes<T> = { readonly [F in keyof T]-?: (of: T) => T[F] | undefined };

/** `of` with each of its fields changed in turn, named. */
function changesOf<T extends object>(of: T, changes: Changes<T>): (readonly [string, T])[] {
  assert.deepEqual(
    Object.keys(of).sort(),
    Object.keys(changes).sort(),
    "each field has its change",
  );
  return Object.keys(changes).flatMap((field) => {
    // EVIDENCE: invariant: a `Changes<T>` has a change under each field of `T`, and no other.
    const value = changes[field as keyof T](of);
    return value === undefined ? [] : [[field, { ...of, [field]: value }] as const];
  });
}

const UNTAKEN = { drawId: 999, site: "main.tease:99:1" } as const;
const otherStatus = (status: string) => (status === "halted" ? "waiting" : "halted");

const EVENTS: Changes<RecordedEvents> = {
  first: ({ first }) => (first === null ? 1 : first + 1),
  count: ({ count }) => count + 1,
};

/** Each field of a result changed, by its kind's own fields, and its kind: a throw for a result, a result for a throw. */
function resultChanges(result: RecordedResult): (readonly [string, RecordedResult])[] {
  const status = result.kind === "unadmitted" ? "running" : result.status;
  const kind: readonly [string, RecordedResult] = [
    "kind",
    result.kind === "thrown"
      ? {
          kind: "returned",
          outcome: null,
          events: { first: null, count: 0 },
          status,
          pausedAt: null,
          randomChoices: [],
          randomRefusal: null,
        }
      : { kind: "thrown", name: "Error", status },
  ];
  const events = (of: Extract<RecordedResult, { readonly events: RecordedEvents }>) =>
    changesOf(of.events, EVENTS).map(([field, changed]): readonly [string, RecordedResult] => [
      `events.${field}`,
      { ...of, events: changed },
    ]);
  const outcome = (of: { readonly outcome: PlainData }) =>
    of.outcome === null ? { kind: "changed" } : null;
  const receipts = (of: { readonly randomChoices: readonly RandomChoiceReceipt[] }) => [
    ...of.randomChoices,
    { ...UNTAKEN, kind: "randomInteger" as const, outcome: number(1) },
  ];
  const refusal = (of: { readonly randomRefusal: PlainData }) =>
    of.randomRefusal === null ? { drawId: UNTAKEN.drawId, message: "changed" } : null;
  switch (result.kind) {
    case "returned":
      return [
        kind,
        ...events(result),
        ...changesOf(result, {
          kind: () => undefined,
          outcome,
          events: () => undefined,
          status: ({ status }) => otherStatus(status),
          pausedAt: ({ pausedAt }) => (pausedAt === null ? 1 : pausedAt + 1),
          randomChoices: receipts,
          randomRefusal: refusal,
        }),
      ];
    case "thrown":
      return [
        kind,
        ...changesOf(result, {
          kind: () => undefined,
          name: ({ name }) => `${name}Changed`,
          status: ({ status }) => otherStatus(status),
        }),
      ];
    case "unadmitted":
      return [
        kind,
        ...events(result),
        ...changesOf(result, {
          kind: () => undefined,
          unadmitted: ({ unadmitted }) => (unadmitted === null ? "changed" : null),
          outcome,
          events: () => undefined,
          randomChoices: receipts,
          randomRefusal: refusal,
        }),
      ];
  }
}

/**
 * Checks that `recording` replays as it is, and that no recording changing one of its fields, or one of an invocation's
 * or its result's, by their own kind, is reproduced. An answer's `input` and the recording's `epoch` are the host's
 * provenance, which no replay can check. `elsewhere` is the save of a state the recording does not begin at.
 */
function assertChangesNotReproduced(
  builds: ReplayBuilds,
  recording: GeneratedRecording,
  elsewhere: string,
) {
  const verdictOf = (changed: GeneratedRecording) => replayGeneratedRecording(builds, changed).kind;
  assert.equal(verdictOf(recording), recording.complete ? "reproduced" : "incomplete");
  assert.notEqual(elsewhere, recording.anchor?.save, "another state");
  const changed: (readonly [string, GeneratedRecording])[] = changesOf(recording, {
    epoch: () => undefined,
    anchor: ({ anchor }) => anchor && { ...anchor, save: elsewhere },
    invocations: ({ invocations }) => invocations.slice(1),
    calls: ({ calls }) => calls + 1,
    endsBy: ({ endsBy }) => (endsBy === "thrown" ? "live" : "thrown"),
    end: () => "{}",
    complete: ({ complete }) => !complete,
    reason: ({ reason }) => (reason === null ? "changed" : null),
  });
  for (const [index, invocation] of recording.invocations.entries()) {
    const at = (field: string, value: RecordedInvocation) =>
      [
        `invocation ${invocation.seq} (${invocation.kind}) ${field}`,
        {
          ...recording,
          invocations: recording.invocations.map((each, place) => (place === index ? value : each)),
        },
      ] as const;
    const fields = changesOf(invocation, {
      seq: ({ seq }) => seq + 1,
      call: ({ call }) => call + 1,
      kind: ({ kind }) => (kind === "setDebugMode" ? "pressPermanentButton" : "setDebugMode"),
      args: ({ args }) => [...args, 0],
      input: ({ kind, input }) => (kind === "completeAction" ? undefined : (input ?? "send")),
      admission: ({ admission }) =>
        admission === null
          ? { kind: "absent" as const }
          : {
              kind: "present" as const,
              queries: [
                ...(admission.kind === "present" ? admission.queries : []),
                { reference: "changed", kind: "image" as const, result: true },
              ],
            },
      control: ({ control }) => ({
        filter: control?.filter ?? null,
        decides: control?.decides ?? true,
        decisions: [...(control?.decisions ?? []), { ...UNTAKEN, decision: { kind: "natural" } }],
      }),
      result: () => undefined,
    });
    for (const [field, value] of fields) changed.push(at(field, value));
    for (const [field, result] of resultChanges(invocation.result))
      changed.push(at(`result.${field}`, { ...invocation, result }));
  }
  for (const [field, value] of changed) assert.notEqual(verdictOf(value), "reproduced", field);
}

/** `source` for `everyKind`: an answer, a draw past it, and events to step to. */
const EVERY_KIND = lines(
  'say "a", instant',
  'let n = askText "Name?"',
  "wait 1 s",
  "let x = randomInteger(1..=4)",
  'say "${n} ${x}", instant',
  'say "b", instant',
  'say "c", instant',
  "wait 20 s",
  "exit",
);

/** A runner of `EVERY_KIND` whose recording holds an invocation of each kind, the switch into the debug form among them. */
function everyKind(builds: Builds): GeneratedPlayerRunner {
  const release = builds.release.fresh(OPTIONS);
  release.beginRecording();
  release.run();
  const action = release.view().foregroundAction;
  assert.ok(action !== null);
  release.answeredBy("enter", () =>
    release.completeAction(
      {
        actionId: action.actionId,
        actionKind: "interaction",
        interactionKind: "text",
        payload: { kind: "submittedText", submittedText: "Ann" },
      },
      { capturedMedia: { holds: () => true } },
    ),
  );
  release.run();
  release.updateInteraction({ actionId: 999 });
  release.reportMediaLoad(999, { kind: "loaded" });
  release.pressPermanentButton(999);
  release.applyExternalStorageEdit({ kind: "changed" });
  release.recordContinueCapture({ wallClockMs: 60_000, temporalContext: DEFAULT_TEMPORAL_CONTEXT });
  release.recordContinueCapture({ sleptMs: 60_000 });
  release.setDebugMode(false);
  const runner = builds.debug.forkFrom(release);
  runner.setRandomControl({
    filter: { kinds: ["randomInteger"] },
    decide: () => ({ kind: "suspend" }),
  });
  runner.observeTime(1_000);
  runner.step();
  runner.stepToEvent();
  const drawId = runner.standing().pendingDraw;
  assert.ok(drawId !== null, "the draw pauses");
  runner.resumeRandomDraw({ drawId, outcome: number(3) });
  runner.runOn();
  runner.run();
  return runner;
}

test("a replay reproduces a recording only as recorded: a change to any field of each kind of invocation, to how the recording ends, or to its end is not reproduced", async () => {
  const builds = await buildsOf(EVERY_KIND);
  const runner = everyKind(builds);
  const recording = recordingOf(runner);
  assert.deepEqual(
    [...new Set(kinds(recording))].sort(),
    [...RECORDED, "intoDebugForm"].sort(),
    "every kind of invocation",
  );
  assertReplaysTo(builds, recording, runner.exportSave());
  assertChangesNotReproduced(builds, recording, runner.exportSave());
});

/** What `call` gives, or the name of what it throws. */
function kindOf(call: () => string): string {
  try {
    return call();
  } catch (error) {
    return error instanceof Error ? error.name : String(error);
  }
}

/** `runner`, whose save cannot be written. */
function unsaved(runner: GeneratedPlayerRunner): GeneratedPlayerRunner {
  return Object.defineProperty(runner, "exportSave", {
    value: () => {
      throw new Error("This save is refused.");
    },
  });
}

type Builds = Awaited<ReturnType<typeof buildsOf>>;

/** `builds`, each runner of which the replay restores or forks cannot be saved. */
function unsavable(builds: Builds): Builds {
  const of = (build: Builds["release"]): Builds["release"] => ({
    ...build,
    restore: (text, options) => unsaved(build.restore(text, options)),
    forkFrom: (from) => unsaved(build.forkFrom(from)),
  });
  return { release: of(builds.release), debug: of(builds.debug) };
}

test("a run of 66,000 events replays them all", async () => {
  const builds = await buildsOf(
    lines(
      "for i in 1..=66000 {",
      '  let line = say "temporary", instant',
      "  line.remove()",
      "}",
      "exit",
    ),
  );
  const runner = builds.release.fresh(OPTIONS);
  runner.beginRecording();
  const { events } = runner.run();
  assert.ok(events.length > 66_000);
  const verdict = replayGeneratedRecording(builds, recordingOf(runner));
  assert.ok(verdict.kind === "reproduced");
  assert.equal(verdict.events.length, events.length);
});
