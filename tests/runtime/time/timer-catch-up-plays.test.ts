import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import baseTest from "node:test";

import { observePlayerRuntimeTime } from "../../../player/runtime/runtime-adapter.js";
import {
  activePlayerRuntimePacingGate,
  playerRuntimeDeadlines,
} from "../../../player/runtime/runtime-view.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type {
  OperationTrace,
  PlayOperation,
  PlayStep,
  PlayTrace,
} from "../../helpers/expected-play/trace.js";
import { generatedBuildOf, generatedSessionOf } from "../../helpers/player/generated-builds.js";
import {
  type Action,
  answer,
  assertSequencesRise,
  at,
  type Event,
  events,
  eventsOf,
  FRESH,
  generated,
  outcomeAt,
  RUN,
  said,
  serviced,
  shownTimerProperties,
  stateAt,
  stateOf,
  timed,
  timeline,
  timers,
  warnings,
} from "./timer-play.js";
import { skipping } from "../../helpers/player-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Timers on generated code when time is observed late: catch-up runs expiry blocks at their due scene time, host input
// waits for it, and settled timers stay as small as what still reads them, each play also restored from its save at
// every stop, the two required equal.

/** The default smart pacing: each say has a reading time. */
const PACED = { seed: 0x1234_5678 };

/**
 * Generous bound for a catch-up that finishes in well under a second. The horizons that use it hold so many silent
 * rounds that expiring them one at a time would take days, so exceeding it means that regression rather than a slow
 * machine; it is not a performance threshold.
 */
const BOUNDED_CATCH_UP_LIMIT_MS = 20_000;

/** Plays its input with `timed` and prints the trace as JSON. See `bounded`. */
const BOUNDED_PLAY_SCRIPT = `
  import { timed } from ${JSON.stringify(new URL("./timer-play.js", import.meta.url).href)};
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const { source, operations, options } = JSON.parse(input);
  process.stdout.write(JSON.stringify(await timed(source, operations, options)));
`;

/**
 * `timed`'s play of `source`, in a child process stopped after `BOUNDED_CATCH_UP_LIMIT_MS`. Catch-up is synchronous, so
 * a node:test `timeout` cannot interrupt it; the child turns a regression to per-round catch-up into a failure instead
 * of a hung suite.
 */
function bounded(
  source: string,
  operations: readonly PlayOperation[],
  options?: Parameters<typeof timed>[2],
): PlayTrace {
  const child = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", BOUNDED_PLAY_SCRIPT],
    {
      input: JSON.stringify({ source, operations, options }),
      encoding: "utf8",
      timeout: BOUNDED_CATCH_UP_LIMIT_MS,
    },
  );
  assert.equal(child.error, undefined, "the catch-up must finish within the bound");
  assert.equal(child.status, 0, child.stderr);
  // EVIDENCE: fixture: the child prints a play's trace, plain data, as JSON.
  return JSON.parse(child.stdout) as PlayTrace;
}

function saidBy(step: OperationTrace): string[] {
  return eventsOf(step).flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

function requested(trace: PlayTrace): Action[] {
  return events(trace).flatMap((event) => (event.kind === "actionRequested" ? [event.action] : []));
}

/** Each timed settlement of `trace` as `[actionId, settlementKind, completedAtMs]`. */
function settlements(trace: PlayTrace): (string | number)[][] {
  return events(trace).flatMap(({ kind, settlement }: Event) =>
    kind === "actionCompleted" && "completedAtMs" in settlement
      ? [[settlement.actionId, settlement.settlementKind, settlement.completedAtMs]]
      : [],
  );
}

/** What a settled timer's handle still reads, the only fields its record keeps. */
const SETTLED_TIMER_KEYS = [
  "timerId",
  "state",
  "display",
  "label",
  "persist",
  "repeatDurationMs",
  "elapsedMs",
];

/** A session that fails after its first message's reading time, with a timer still running. */
const FAILING =
  'function dynamic(value) {\n    return value\n}\nlet t = timer async 60 s { }\nsay "first", 10 s\nlet zero = dynamic(0)\nlet x = 1 / zero\nexit';

/** A skip of the reading time the play last left in front. */
const skip: PlayStep = (before) => ({
  kind: "completeAction",
  request: {
    actionId: stateAt({ operations: before }).foregroundAction!.actionId,
    actionKind: "chatPacingGate",
    payload: { kind: "skip" },
  },
});

test("repeat overrides, nested and interrupting expiry blocks, and stops stay saveable and ordered", async () => {
  const override = await timed(
    "let t = timer(duration: (1..=3) s, async: true, repeat: true)\nt.repeatDuration = 2 s\nwait 8 s\nexit",
    serviced(4),
    { compileWarnings: ["TSV043"], fresh: { ...FRESH, seed: 0x8765_4321 } },
  );
  // Only the first round comes from the range; every later round lasts the assigned 2 s without a draw.
  const drawn = stateAt(override, 0);
  // This seed's first round is 3 s, which differs from the assigned 2 s.
  assert.equal(timers(drawn)[0]!.timer.deadlineMs, 3_000);
  for (let index = 2; index < override.operations.length - 1; index += 2) {
    const state = stateAt(override, index);
    const { timer } = timers(state)[0]!;
    assert.deepEqual(
      [timer.roundDurationMs, timer.deadlineMs],
      [2_000, state.observedSessionTimeMs + 2_000],
    );
  }
  for (const step of override.operations) assert.deepEqual(stateOf(step.state).rng, drawn.rng);
  assert.equal(override.ending, "halted");

  const rootEnd = await timed(
    'timer async 1 s {\n  timer async 0 ms { say "nested" }\n  wait 1 s\n}\nwait 2 s\nexit',
    timeline(1_000, 2_000, 3_000),
  );
  // The block's wait holds the main wait for one second, so the session ends at 3 s.
  assert.deepEqual(said(rootEnd), ["nested"]);
  assert.equal(rootEnd.ending, "halted");

  const depth = await timed(
    'function f {\n  wait 2 s\n  return 1\n}\ntimer async 1 s { say "interrupt" }\nlet x = f()\nsay "x ${x}"\nexit',
    timeline(3_000),
    { fresh: { ...FRESH, maxCallDepth: 1 } },
  );
  // The expiry block interrupts the wait inside f, which then returns 1.
  assert.deepEqual(said(depth), ["interrupt", "x 1"]);
  assert.equal(depth.ending, "halted");

  const huge = await timed(
    "let t = timer async 1 s\nt.remaining = 10000000000000000000 h\nwait 1 s\nexit",
    [RUN],
    { compileWarnings: ["TSV043"] },
  );
  assert.equal(huge.failure?.code, "TSR050");

  const deferred = await timed(
    'timer async 1 s { say "interrupt" }\nwait 2 s\nexit',
    timeline(2_000),
  );
  assert.equal(stateAt(deferred, 1).currentSessionTimeMs, 1_000, "the earlier block runs first");
  assert.equal(
    stateAt(deferred, 1).foregroundAction?.actionId,
    stateAt(deferred, 0).foregroundAction!.actionId,
  );
  assert.deepEqual(said(deferred), ["interrupt"]);
  assert.equal(deferred.ending, "halted");

  const stopSource =
    'let second = timer async 2 s { say "second" }\nlet first = timer async 1 s { second.stop() }\nwait 3 s\nexit';
  const stopped = await timed(stopSource, timeline(3_000));
  assert.deepEqual(said(stopped), [], "a block that ran first can still stop a later timer");
  const [second, first, wait] = requested(stopped);
  assert.deepEqual([second?.kind, first?.kind, wait?.kind], ["timer", "timer", "delay"]);
  // `first` expires naturally at 1 s and its block stops `second` then, before its 2-s deadline.
  const stopSettlements = [
    [first!.actionId, "finished", 1_000],
    [second!.actionId, "stopped", 1_000],
    [wait!.actionId, "completed", 3_000],
  ];
  assert.deepEqual(settlements(stopped), stopSettlements);
  assert.equal(stopped.ending, "halted");

  const observedTwice = await timed(stopSource, [RUN, at(1_000), at(3_000), RUN]);
  assert.deepEqual(
    saidBy(observedTwice.operations.at(-1)!),
    [],
    "a queued block runs before later due work even across repeated observations",
  );
  assert.deepEqual(settlements(observedTwice), stopSettlements);
  const onTime = await timed(stopSource, timeline(1_000, 3_000));
  assert.deepEqual(events(observedTwice), events(onTime));
  assert.deepEqual(stateAt(observedTwice), stateAt(onTime));
});

test("a late observation across 10^12 silent fixed rounds ends with on-time elapsed and remaining", () => {
  // A scoped regression oracle for catch-up that does not expire silent rounds one at a time
  // (docs/runtime/TIME-AND-MEDIA.md): that path cannot reach this horizon within the bound. The values follow from the
  // anchor formula.
  const late = bounded(
    'let t = timer(duration: 1 ms, async: true, repeat: true)\nwait 1000000000 s\nsay "${t.elapsed == 1000000000 s} ${t.remaining == 1 ms}"\nexit',
    [RUN, at(1e12), RUN],
    { compileWarnings: [] },
  );
  // The round ending with the wait settles first by action ID, so the next 1-ms round has just started.
  assert.deepEqual(said(late), ["true true"]);
  assert.equal(late.ending, "halted");
});

test("late observations run expiry blocks at their due scene time, like on-time observations", async () => {
  // Each source's on-time observations, in seconds.
  const cases: readonly (readonly [
    string,
    readonly number[],
    readonly string[],
    (readonly string[])?,
  ])[] = [
    [
      'timer async 1 s { timer async 0 s { say "nested" } }\ntimer async 2 s { say "second" }\nwait 10 s\nexit',
      [1, 2, 3],
      ["nested", "second"],
    ],
    [
      'timer async 1 s {\n  timer async 0 s { say "nested" }\n  wait 1 s\n}\ntimer async 3 s { say "second" }\nwait 10 s\nexit',
      [1, 2, 3, 4],
      ["nested", "second"],
    ],
    [
      'let t = timer(duration: 1 s, async: true, repeat: true)\ntimer async 2 s { t.repeatDuration = 10 s }\nwait 5 s\nsay "${t.remaining} ${t.elapsed}"\nexit',
      [1, 2, 3, 5],
      ["8 seconds 5 seconds"],
      ["TSV043"],
    ],
    [
      'let t = timer async 3 s { say "too late" }\ntimer async 1 s {\n  wait 1 s\n  t.stop()\n}\nwait 10 s\nexit',
      [1, 2, 3, 5],
      [],
    ],
  ];
  for (const [source, seconds, expected, compileWarnings = []] of cases) {
    const onTime = seconds.map((second) => second * 1_000);
    assert.deepEqual(
      said(await timed(source, timeline(...onTime), { compileWarnings })),
      expected,
      source,
    );
    assert.deepEqual(
      said(await timed(source, timeline(onTime.at(-1)!), { compileWarnings })),
      expected,
      `late: ${source}`,
    );
  }
  // Scene-time replay makes the complete result independent of observation cadence, not only the output: with reading
  // times, one play observes every 250 ms up to 12 s, the other at 12 s only. The last sets its timer up after a
  // message's reading time and the wait after it.
  const everyQuarter = Array.from({ length: 48 }, (_, index) => (index + 1) * 250);
  const scripts: readonly (readonly [string, readonly string[]])[] = [
    ...cases.map(([source, , , compileWarnings = []]) => [source, compileWarnings] as const),
    [
      'say "a"\nwait 1 s\nlet t = timer async 2 s { say "block" }\nwait 3 s\nsay "b"\nt.stop()\nwait 1 s\nexit',
      [],
    ],
  ];
  for (const [source, compileWarnings] of scripts) {
    const onTime = await timed(source, timeline(...everyQuarter), {
      fresh: PACED,
      compileWarnings,
    });
    const late = await timed(source, timeline(12_000), { fresh: PACED, compileWarnings });
    assert.deepEqual(events(late), events(onTime), `events: ${source}`);
    assert.deepEqual(stateAt(late), stateAt(onTime), `state: ${source}`);
  }
});

test("catch-up holds for a queued block behind a commit window and timer settlements record scene time", async () => {
  const source =
    'let t = timer async 3 s { say "too late", 0 s }\ntimer async 1 s { t.stop() }\nsay "first", 2 s\nsay "second", 1 s\nlet name = askText hint: "Hold"\nexit';
  const onTime = await timed(source, timeline(1_000, 2_000, 3_000, 5_000), { fresh: PACED });
  const late = await timed(source, timeline(5_000), { fresh: PACED });
  assert.deepEqual(said(onTime), ["first", "second"]);
  assert.deepEqual(said(late), said(onTime));

  const silent = await timed("timer async 1 s\nwait 10 s\nexit", timeline(5_000));
  const settled = events(silent).find(
    ({ kind, settlement }) => kind === "actionCompleted" && settlement.actionKind === "timer",
  );
  assert.equal(settled?.settlement.completedAtMs, 1_000);
});

test("reading times in blocks, skips while a block is queued, and terminal completions keep queued blocks valid", async () => {
  const paced = await timed(
    'timer async 1 s { say "handler", 2 s }\nlet name = askText hint: "Name"\nexit',
    timeline(5_000),
    { fresh: PACED },
  );
  assert.deepEqual(said(paced), ["handler"]);
  // The block held for its message's two seconds, then the field came back.
  const field = stateAt(paced);
  assert.equal(field.foregroundAction?.kind, "interaction");
  assert.equal(field.foregroundAction?.createdAtMs, 0);
  assert.deepEqual(
    [
      field.lastSettlement?.actionKind,
      field.lastSettlement?.settlementKind,
      field.lastSettlement?.completedAtMs,
    ],
    ["chatPacingGate", "completed", 3_000],
  );

  const queued = await timed(
    'timer async 1 s { say "first", 2 s }\ntimer async 3 s { say "second", 0 s }\nwait 10 s\nexit',
    timeline(5_000),
    { fresh: PACED },
  );
  assert.deepEqual(said(queued), ["first", "second"]);

  // A block due during a reading time interrupts it at once; a skip waits until the due block has run.
  const skipping = await timed(
    'timer async 1 s { say "handler", 0 s }\nsay "first", 2 s\nwait 10 s\nexit',
    [RUN, at(1_500), skip, RUN, skip, RUN],
    { fresh: PACED },
  );
  const blockDue = stateAt(skipping, 1);
  assert.equal(blockDue.pendingTimerHandlers.length, 1);
  const gate = blockDue.foregroundAction!;
  assert.equal(gate.kind, "chatPacingGate");
  assert.equal(outcomeAt(skipping, 2), "executionPending");
  assert.deepEqual(saidBy(skipping.operations[3]!), ["handler"]);
  // The block took no time, so the reading time still ends at 2 s, and a skip now ends it.
  const reading = stateAt(skipping, 3).foregroundAction!;
  assert.deepEqual(
    [reading.actionId, reading.kind, reading.deadlineMs],
    [gate.actionId, "chatPacingGate", 2_000],
  );
  assert.equal(outcomeAt(skipping, 4), "completed");
  assert.deepEqual(
    eventsOf(skipping.operations[5]!).flatMap((event) =>
      event.kind === "actionRequested" ? [event.action.kind] : [],
    ),
    ["delay"],
  );

  const press: PlayStep = (before) => ({
    kind: "completeAction",
    request: {
      actionId: stateAt({ operations: before }).foregroundAction!.actionId,
      actionKind: "interaction",
      interactionKind: "button",
      payload: { kind: "activate" },
    },
  });
  const button = await timed(
    'timer async 1 s { say "handler", 0 s }\nshowButton "Continue"\nexit',
    [RUN, at(5_000), press, RUN, press, RUN],
  );
  assert.equal(outcomeAt(button, 2), "executionPending");
  assert.deepEqual(saidBy(button.operations[3]!), ["handler"]);
  assert.equal(outcomeAt(button, 4), "completed");
  assert.equal(button.ending, "halted");
});

test("work due exactly at the observed time settles once execution waits or ends", async () => {
  const cases: readonly (readonly [string, readonly number[]])[] = [
    // A block's pacing is due when the script ends at the same deadline.
    ['timer async 1 s { say "block", 1 s }\nwait 2 s\nexit', [1_000, 2_000]],
    // A nested timer is due when the script resumes and waits again at the same deadline.
    [
      'timer async 0.5 s { timer async 0.5 s { say "nested", instant } }\nwait 1 s\nwait 1 s\nsay "main", instant\nexit',
      [500, 1_000, 2_000],
    ],
    [
      'timer async 0.5 s { timer async 0.5 s { say "nested", instant } }\nwait 1 s\nshowButton "Go"\nexit',
      [500, 1_000],
    ],
    // A waiting block with another timer due at its wait's deadline.
    [
      'timer async 1 s { wait 1 s }\ntimer async 2 s { say "second", instant }\nwait 5 s\nexit',
      [1_000, 2_000, 5_000],
    ],
  ];
  for (const [source, onTimeSchedule] of cases) {
    const exact = await timed(source, timeline(...onTimeSchedule), { fresh: PACED });
    const late = await timed(source, timeline(onTimeSchedule.at(-1)!), { fresh: PACED });
    assert.deepEqual(events(late), events(exact), source);
    assert.deepEqual(stateAt(late), stateAt(exact), source);
    // The Playroom's deadlines after the exact schedule, which its scene clock wakes at: none already due.
    let playroom = await generatedSessionOf(generatedBuildOf(source), PACED);
    for (const nowMs of onTimeSchedule)
      playroom = observePlayerRuntimeTime(playroom, nowMs).session;
    const observedMs = playroom.state.observedSessionTimeMs;
    assert.deepEqual(
      playerRuntimeDeadlines(playroom.state).filter((deadline) => deadline <= observedMs),
      [],
      source,
    );
  }
});

test("a failed session accepts no host input and schedules no further observation", async () => {
  const session = createFreshGeneratedSession(await generated(FAILING), PACED);
  session.run();
  const gate = session.view().foregroundAction;
  assert.equal(gate?.kind, "chatPacingGate");
  session.observeTime(10_000);
  session.run();
  assert.equal(session.view().status, "failed");
  // The timer is still active, but a failed session settles nothing further.
  assert.equal(session.view().backgroundActions[0]?.kind, "timer");
  assert.equal(session.observeTime(70_000).outcome.kind, "observed");
  assert.deepEqual(session.inspectState().state.pendingTimerHandlers, []);
  const before = session.exportSave();
  const skipped = session.completeAction({
    actionId: gate!.actionId,
    actionKind: "chatPacingGate",
    payload: { kind: "skip" },
  });
  assert.equal(skipped.outcome.kind, "alreadySettled");
  assert.deepEqual(skipped.events, []);
  assert.equal(session.exportSave(), before);

  // The Playroom schedules no further observation and shows no reading time.
  let playroom = await generatedSessionOf(generatedBuildOf(FAILING), PACED);
  for (const nowMs of [10_000, 70_000])
    playroom = observePlayerRuntimeTime(playroom, nowMs).session;
  assert.equal(playroom.state.status, "failed");
  assert.deepEqual(playerRuntimeDeadlines(playroom.state), []);
  assert.equal(activePlayerRuntimePacingGate(playroom.state), null);
});

test("host input waits for scene-time catch-up and for an expiry block due at the same time", async () => {
  // An answer at 5 s must not continue the script at the 1 s scene time of a queued block.
  const late = await timed(
    'let answer = "old"\ntimer async 1 s { say answer, instant }\nanswer = askText "Name?"\nsay answer, instant\nwait 1 s\nshowButton "Done"\nexit',
    [RUN, at(5_000), answer("new"), RUN, answer("new"), RUN],
  );
  assert.equal(outcomeAt(late, 2), "executionPending", "the due block runs before input");
  assert.deepEqual(stateAt(late, 2), stateAt(late, 1));
  assert.deepEqual(eventsOf(late.operations[2]!), []);
  assert.equal(stateAt(late, 3).currentSessionTimeMs, 5_000);
  assert.deepEqual(said(late, 3), ["Name?", "old"]);
  assert.equal(outcomeAt(late, 4), "completed");
  assert.deepEqual(said(late), ["Name?", "old", "new"]);
  const waiting = stateAt(late).foregroundAction!;
  assert.deepEqual([waiting.kind, waiting.deadlineMs], ["delay", 6_000]);

  // At equal time the due block still runs first, and its exit cancels the question.
  const exiting = await timed(
    'timer async 1 s { exit }\nlet answer = askText "Your answer"\nsay answer\nexit',
    [RUN, at(1_000), answer("too late"), RUN, answer("too late")],
  );
  const equal = stateAt(exiting, 1);
  assert.equal(equal.currentSessionTimeMs, equal.observedSessionTimeMs);
  assert.equal(outcomeAt(exiting, 2), "executionPending");
  assert.deepEqual(stateAt(exiting, 2), equal);
  assert.equal(stateAt(exiting, 3).status, "halted");
  assert.equal(outcomeAt(exiting, 4), "staleAction");
});

test("late rounds from a fractional start match on time, plateaued rounds end normally, zero remaining finishes, and a zero-based repeat range fails", async () => {
  // Lengths are whole (#4130); the fraction is the scene's start at 0.3 ms, measured by its host.
  const fractional =
    'let t = timer(duration: 1 ms, async: true, repeat: true)\ntimer async 10 ms {\n  if t.remaining > 0 ms { say "long", 0 s }\n  else { say "short", 0 s }\n}\nwait 20 ms\nexit';
  const fromFraction = { compileWarnings: [], fresh: { ...FRESH, initialSessionTimeMs: 0.3 } };
  // On time: about each round's deadline up to the block's, as a Playroom that is never late would observe.
  const timely = await timed(
    fractional,
    timeline(...Array.from({ length: 10 }, (_, index) => 0.3 + index + 1)),
    fromFraction,
  );
  const late = await timed(fractional, timeline(10.3), fromFraction);
  assert.deepEqual(said(late), said(timely));
  assert.deepEqual(timers(stateAt(late))[0]!.timer, timers(stateAt(timely))[0]!.timer);

  // From half a millisecond below 2^52 ms, two rounds' deadlines round to the same time; the rounds end normally.
  const plateau = 2 ** 52 - 0.5;
  const tiny = bounded(
    "timer(duration: 1 ms, async: true, repeat: true)\nwait 3 ms\nexit",
    [RUN, at(plateau + 3), RUN],
    { fresh: { ...FRESH, initialSessionTimeMs: plateau } },
  );
  assert.equal(stateAt(tiny).foregroundAction, null);
  // A failure would also clear the foreground action; the session must end normally.
  assert.equal(tiny.ending, "halted");
  assert.equal(stateAt(tiny).failure, null);
  assert.ok(events(tiny).every((event) => event.kind !== "runtimeFailure"));

  const adjusted = await timed(
    "wait 1 ms\nlet t = timer async 2 ms\nt.remaining = 0 ms\nwait 1 ms\nexit",
    timeline(1),
    { compileWarnings: ["TSV043"] },
  );
  assert.equal(stateAt(adjusted).status, "waiting");
  const issued = requested(adjusted).find((action) => action.kind === "timer");
  assert.ok(issued);
  // Setting remaining to zero expires the one-shot timer at once.
  assert.deepEqual(
    stateAt(adjusted).settledTimers.map((timer) => [timer.timerId, timer.state]),
    [[issued.timer.timerId, "finished"]],
  );

  const range = await timed(
    "timer(duration: (n..2) s, async: true, repeat: true)\nwait 10 s\nexit",
    [RUN],
    { fresh: { ...FRESH, globals: { n: 0 } } },
  );
  assert.equal(range.failure?.code, "TSR050");
  assert.deepEqual(
    stateAt(range).rng,
    stateOf(range.start).rng,
    "an invalid range fails before its round is drawn",
  );
});

test("plateaued rounds terminate, a failed catch-up settles nothing further, and index exhaustion matches on time", async () => {
  // From half a millisecond below 2^52 ms, the second and third rounds' deadlines both round to 2^52 + 2 ms.
  const plateau = 2 ** 52 - 0.5;
  const walked = bounded(
    'let t = timer(duration: 1 ms, async: true, repeat: true) { say "round", 0 s }\nwait 3 ms\nexit',
    [RUN, at(2 ** 52), RUN, at(2 ** 52 + 2), RUN, at(2 ** 52 + 3), RUN],
    { fresh: { ...FRESH, initialSessionTimeMs: plateau } },
  );
  assert.equal(walked.ending, "halted");
  assert.deepEqual(
    walked.operations.map((step) => saidBy(step).length),
    [0, 0, 1, 0, 2, 0, 0],
  );

  // A block that fails while it is caught up (generated code has no instruction budget, ADR 0028).
  const failing = bounded(
    "function dynamic(value) {\n    return value\n}\nlet zero = dynamic(0)\nlet t = timer(duration: 1 ms, async: true, repeat: true) { let x = 1 / zero }\nwait 2 ms\nexit",
    [RUN, at(1), RUN, at(5)],
  );
  const failed = stateAt(failing, 2);
  assert.equal(failed.failure?.code, "TSR036");
  assert.equal(stateAt(failing).currentSessionTimeMs, failed.currentSessionTimeMs);
  assert.equal(stateAt(failing).observedSessionTimeMs, 5);
  assert.deepEqual(
    eventsOf(failing.operations.at(-1)!),
    [],
    "a failed session settles nothing further",
  );

  // The constants are a regression oracle scoped to the current private index limit, zero-based `Number.MAX_SAFE_INTEGER
  // - 2`: the last 1 ms round ends at (MAX_SAFE_INTEGER - 1) ms, so the finished timer's elapsed time stays at most that
  // ("end"), and the exhausted timer is finished. The on-time play observes the last rounds' deadlines after catching
  // up to just before them.
  const last = Number.MAX_SAFE_INTEGER - 1;
  const indexLimit = `let t = timer(duration: 1 ms, async: true, repeat: true)\nwait ${last} ms\nif t.elapsed > ${last} ms { say "extra", 0 s }\nelse { say "end \${t.state}", 0 s }\nexit`;
  const caughtUp: PlayOperation[] = [RUN, at(last - 5), RUN];
  const lastRounds = [last - 4, last - 3, last - 2, last - 1, last];
  const options = { compileWarnings: [] };
  const prefix = bounded(
    indexLimit,
    [...caughtUp, ...lastRounds.flatMap((nowMs) => [at(nowMs), RUN])],
    options,
  );
  const late = bounded(indexLimit, [...caughtUp, at(last), RUN], options);
  assert.deepEqual(said(late), ["end finished"]);
  // docs/runtime/TIME-AND-MEDIA.md documents the late-versus-on-time equality and that an exhausted index finishes the
  // timer, not the index value.
  assert.deepEqual(said(prefix), said(late));
  assert.deepEqual(stateAt(late).settledTimers, stateAt(prefix).settledTimers);
});

test("settled timers stay readable through every handle and expiry block that still reaches them", async () => {
  const trace = await timed(
    [
      "let kept = []",
      "let table = dict{}",
      "function scene {",
      "  let local = timer async 1 s",
      "  timer async 3 s {",
      '    say "timer ${local.state}"',
      "  }",
      "  local.stop()",
      "}",
      "function short {",
      "  timer async 1 s {",
      "    wait 1 s",
      '    say "late block"',
      "  }",
      "}",
      "scene()",
      "short()",
      "kept.add(timer async 5 s)",
      "kept[0].stop()",
      'table["keyed"] = timer async 5 s',
      'table["keyed"].stop()',
      "wait 4 s",
      'say "${kept[0].state} ${table["keyed"].state} ${kept[0].elapsed}"',
      "exit",
    ].join("\n"),
    // Each next deadline until the end, plain, restored and forked at every stop, the three equal.
    serviced(4),
    { fork: true },
  );
  assert.deepEqual(said(trace), ["late block", "timer stopped", "stopped stopped 0 seconds"]);
  assert.equal(trace.ending, "halted");
  assertSequencesRise(trace);
  // The list and the dict keep theirs; the rest went once their scope or block no longer needed them.
  assert.deepEqual(
    stateAt(trace).settledTimers.map((timer) => timer.timerId),
    [4, 5],
  );
});

test("a settled timer record keeps only what its handle reads, the same at every save", async () => {
  const source = [
    "function start(n: integer): timer {",
    '  let t = timer(duration: 2 s, async: true, display: "mystery", label: "Beat", repeat: true) { say "beat ${n}" }',
    "  return t",
    "}",
    "let beat = start(1)",
    'let once = timer(duration: 1 s, async: true, label: "Once") { say "once ${once.state}" }',
    'let cut = timer async 10 s "Cut"',
    "let plain = timer async 20 s",
    "wait 3 s",
    "beat.repeatDuration = 3 s",
    "beat.stop()",
    "cut.stop()",
    "plain.stop()",
    "wait 1 s",
    "for t in [beat, once, cut, plain] {",
    "  say t",
    '  say "${t.remaining} ${t.elapsed} ${t.display} ${t.label} ${t.state} ${t.repeatDuration}"',
    "  t.pause()",
    "  t.resume()",
    "  t.remaining = 1 s",
    '  t.display = "visible"',
    "  t.repeatDuration = 2 s",
    "  t.stop()",
    '  say "${t.remaining} ${t.elapsed} ${t.display} ${t.state}"',
    "}",
    "exit",
  ].join("\n");
  // Each next deadline until the end, plain, restored and forked at every stop, the three equal.
  const compileWarnings = ["TSV043", ...shownTimerProperties(2), "TSV043", "TSV043", "TSV043"];
  const trace = await timed(source, serviced(4), { fork: true, compileWarnings });
  // Settled timers read no time left and the time they ran; controls change nothing and warn, except the silent stop.
  assert.deepEqual(said(trace), [
    "once finished",
    "beat 1",
    '<timer "Beat", stopped>',
    "0 seconds 3 seconds mystery Beat stopped 3 seconds",
    "0 seconds 3 seconds mystery stopped",
    '<timer "Once", finished>',
    "0 seconds 1 second visible Once finished null",
    "0 seconds 1 second visible finished",
    '<timer "Cut", stopped>',
    "0 seconds 3 seconds visible Cut stopped null",
    "0 seconds 3 seconds visible stopped",
    "<timer, stopped>",
    "0 seconds 3 seconds visible null stopped null",
    "0 seconds 3 seconds visible stopped",
  ]);
  assert.equal(warnings(trace).filter((code) => code === "TSW010").length, 20);
  assert.equal(trace.ending, "halted");
  assertSequencesRise(trace);
  // Each stop's exported save, the play's stops taken again on a session of its own.
  const session = createFreshGeneratedSession(await generated(source, compileWarnings), FRESH);
  const kept: object[] = [];
  const keep = () => {
    // EVIDENCE: fixture: a generated save is plain JSON data whose state holds today's `settledTimers` records.
    const saved = JSON.parse(session.exportSave()) as { state: { settledTimers: object[] } };
    kept.push(...saved.state.settledTimers);
  };
  session.run();
  keep();
  for (const { operation } of trace.operations) {
    if (operation.kind !== "observeTime") continue;
    session.observeTime(operation.nowMs);
    session.run();
    keep();
  }
  assert.ok(kept.length > 0);
  for (const timer of kept) {
    assert.deepEqual(new Set(Object.keys(timer)), new Set(SETTLED_TIMER_KEYS));
  }
});

test("a long start and stop loop keeps settledTimers and the save bounded", async () => {
  const session = createFreshGeneratedSession(
    await generated(
      [
        "let count = 0",
        "while count < 200 {",
        "  let lap = timer async 5 s",
        "  lap.stop()",
        "  count += 1",
        "  wait 1 s",
        "}",
        'say "stopped ${count}"',
        "exit",
      ].join("\n"),
    ),
    FRESH,
  );
  const lines: string[] = [];
  const say = ({ events }: { readonly events: readonly { readonly kind: string }[] }) => {
    for (const event of events)
      if (event.kind === "say" && "text" in event) lines.push(String(event.text));
  };
  say(session.run());
  const sizes: number[] = [];
  for (let round = 1; round <= 200; round += 1) {
    const save = session.exportSave();
    // EVIDENCE: fixture: a generated save is plain JSON data whose state holds today's `settledTimers` records.
    const { settledTimers } = (
      JSON.parse(save) as { state: { settledTimers: { timerId: number }[] } }
    ).state;
    // Only this round's timer, which `lap` still holds during its wait, is kept.
    assert.deepEqual(
      settledTimers.map((timer) => timer.timerId),
      [round],
    );
    sizes.push(save.length);
    say(session.observeTime(round * 1_000));
    say(session.run());
  }
  assert.deepEqual(lines, ["stopped 200"]);
  // Without collection each stopped round would add its record (about 120 bytes here); from round 11 to 200 the save
  // grows by less than 100 bytes, its counter's digits and the like.
  assert.ok(sizes.at(-1)! - sizes[10]! < 100, String(sizes.at(-1)! - sizes[10]!));
});
