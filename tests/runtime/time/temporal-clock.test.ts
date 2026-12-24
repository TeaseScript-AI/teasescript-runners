import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import {
  temporalCaptureAt,
  temporalCaptureShownAt,
  type RuntimeTemporalCapture,
} from "../../../src/runtime/host-data/temporal-captures.js";
import { DEFAULT_TEMPORAL_CONTEXT, type TemporalContext } from "../../../src/temporal.js";
import { AMSTERDAM, utc } from "../../helpers/runtime/temporal-fixtures.js";
import { FRESH, generated } from "./timer-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** 18:00 in Amsterdam on Sunday 4 October 2026. */
const START = utc("2026-10-04T16:00:00");
const NEUTRAL = DEFAULT_TEMPORAL_CONTEXT;

/** A session driven as the Playroom drives it; every operation keeps its events and is restored from its save. */
interface Session {
  readonly build: Awaited<ReturnType<typeof generated>>;
  session: GeneratedRuntimeSession;
  readonly events: GeneratedEvent[];
}

async function session(
  source: string,
  options: {
    readonly wallClockMs?: number | null;
    readonly persistentScriptStorage?: boolean;
  } = {},
): Promise<Session> {
  const build = await generated(source);
  const { wallClockMs = START, ...rest } = options;
  return {
    build,
    session: createFreshGeneratedSession(build, {
      ...FRESH,
      temporalContext: AMSTERDAM,
      ...(wallClockMs === null ? {} : { wallClockMs }),
      ...rest,
    }),
    events: [],
  };
}

/** `operate` on `current`'s session, its events kept, the session then restored from its save. */
function apply<T extends { readonly events: readonly GeneratedEvent[] }>(
  current: Session,
  operate: (session: GeneratedRuntimeSession) => T,
): T {
  const operation = operate(current.session);
  current.events.push(...operation.events);
  current.session = restoreGeneratedSession(current.build, current.session.exportSave());
  return operation;
}

function runSession(current: Session): Session {
  apply(current, (session) => session.run());
  return current;
}

/** Observes `atMs` and runs whatever became due, as a live Playroom does. */
function observe(current: Session, atMs: number): Session {
  const observed = apply(current, (session) => session.observeTime(atMs, []));
  assert.equal(observed.outcome.kind, "observed");
  return runSession(current);
}

/** Records a Continue capture without running; the Playroom runs the session right after it. */
function continueAt(
  current: Session,
  wallClockMs: number,
  temporalContext?: TemporalContext,
): Session {
  const recorded = apply(current, (session) =>
    session.recordContinueCapture({
      wallClockMs,
      ...(temporalContext === undefined ? {} : { temporalContext }),
    }),
  );
  assert.equal(recorded.outcome.kind, "recorded");
  return current;
}

function answer(current: Session, optionIndex = 0): Session {
  const action = current.session.view().foregroundAction;
  assert.ok(action?.kind === "interaction");
  const completed = apply(current, (session) =>
    session.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: action.interactionKind,
      payload: { kind: "selectedOption", optionIndex },
    }),
  );
  assert.equal(completed.outcome.kind, "completed");
  return current;
}

function says(current: Session): string[] {
  return current.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

function copy(current: Session): Session {
  return { build: current.build, session: current.session.fork(), events: [...current.events] };
}

const stateOf = (current: Session) => current.session.inspectState().state;

function iso(epochMs: number): string {
  return new Date(epochMs).toISOString().replace(".000Z", "Z");
}

function choiceTexts(current: Session): string[] {
  const action = current.session.view().foregroundAction;
  assert.ok(action?.kind === "interaction" && action.ui.kind === "choice");
  return action.ui.options.map((option) => option.text);
}

test("the getters read the captured wall clock through the captured zone as scene time advances", async () => {
  const day = observe(
    runSession(
      await session(
        [
          "say getAbsoluteDateTime().toISO()",
          "say getDateTime().toISO()",
          "wait 90 s",
          "say getTime().toISO()",
          "say getDate().weekday",
          "exit",
        ].join("\n"),
      ),
    ),
    90_000,
  );
  assert.deepEqual(says(day), ["2026-10-04T16:00:00Z", "2026-10-04T18:00", "18:01:30", "Sunday"]);

  // When summer time ends, the timestamp moves on while the local clock goes back an hour.
  const fallBack = observe(
    runSession(
      await session(
        [
          "say getAbsoluteDateTime().toISO()",
          "say getTime().toISO(), instant",
          "wait 1 s",
          "say getAbsoluteDateTime().toISO()",
          "say getTime().toISO()",
          "exit",
        ].join("\n"),
        { wallClockMs: utc("2026-10-25T00:59:59") },
      ),
    ),
    1_000,
  );
  assert.deepEqual(says(fallBack), [
    "2026-10-25T00:59:59Z",
    "02:59:59",
    "2026-10-25T01:00:00Z",
    "02:00",
  ]);
});

test("a late observation gives the same events and state as observing every deadline on time", async () => {
  const plain = runSession(
    await session(
      "wait 1 s\nsay getAbsoluteDateTime().toISO(), instant\nwait 1.0004 s\nsay getAbsoluteDateTime().toISO()\nexit",
    ),
  );
  const onTime = observe(observe(copy(plain), 1_000), 2_000.4);
  const late = observe(copy(plain), 2_000.4);
  // The fractional wait length rounds to a whole millisecond; the scene clock keeps the observed fraction.
  assert.deepEqual(says(late), ["2026-10-04T16:00:01Z", "2026-10-04T16:00:02Z"]);
  assert.deepEqual(late.events, onTime.events);
  assert.equal(late.session.exportSave(), onTime.session.exportSave());

  // The same holds for a timer handler interrupting the script, with a Continue recorded before catch-up.
  const interrupted = observe(
    runSession(
      await session(
        [
          "timer async 50 ms {",
          "    say getAbsoluteDateTime().toISO(), instant",
          "    wait 75 ms",
          "    say getAbsoluteDateTime().toISO()",
          "}",
          "wait 200 ms",
          "say getAbsoluteDateTime().toISO()",
          "exit",
        ].join("\n"),
      ),
    ),
    100,
  );
  continueAt(interrupted, START + 10_000, NEUTRAL);
  // The main wait stands still while the block waits from 50 ms to 125 ms, so it ends at 275 ms.
  const lateCatchUp = observe(runSession(copy(interrupted)), 275);
  const onTimeCatchUp = observe(observe(runSession(copy(interrupted)), 125), 275);
  assert.deepEqual(says(lateCatchUp), [iso(START + 50), iso(START + 10_025), iso(START + 10_175)]);
  assert.deepEqual(lateCatchUp.events, onTimeCatchUp.events);
  assert.equal(lateCatchUp.session.exportSave(), onTimeCatchUp.session.exportSave());
});

test("a Continue capture applies from the saved observed time; saved catch-up keeps the earlier one", async () => {
  const saved = runSession(
    await session(
      "wait 1 s\nsay getAbsoluteDateTime().toISO()\nwait 10 s\nsay getAbsoluteDateTime().toISO()\nexit",
    ),
  );
  // The session was saved after observing 5 s, with the 1 s wait due but its continuation not yet run.
  apply(saved, (session) => session.observeTime(5_000, []));
  assert.equal(stateOf(saved).currentSessionTimeMs, 1_000);
  const resumed = observe(runSession(continueAt(saved, utc("2026-10-05T09:00:00"))), 11_000);
  assert.deepEqual(says(resumed), ["2026-10-04T16:00:01Z", "2026-10-05T09:00:06Z"]);

  // Due exactly at the boundary: execution from the boundary on uses the new capture.
  const atBoundary = runSession(await session("wait 1 s\nsay getAbsoluteDateTime().toISO()\nexit"));
  apply(atBoundary, (session) => session.observeTime(1_000, []));
  continueAt(atBoundary, utc("2026-10-05T09:00:00"));
  assert.deepEqual(says(runSession(atBoundary)), ["2026-10-05T09:00:00Z"]);
});

test("Continues recorded before catch-up each apply from their own boundary", async () => {
  const pending = runSession(
    await session(
      [
        "wait 1 s",
        "say getAbsoluteDateTime().toISO()",
        "wait 5.5 s",
        "say getAbsoluteDateTime().toISO()",
        "wait 5 s",
        "say getAbsoluteDateTime().toISO()",
        "exit",
      ].join("\n"),
    ),
  );
  apply(pending, (session) => session.observeTime(5_000, []));
  continueAt(pending, utc("2026-10-05T09:00:00"));
  // A second Continue before the first boundary was reached, after observing 8 s while nothing ran.
  apply(pending, (session) => session.observeTime(8_000, []));
  continueAt(pending, utc("2026-10-06T07:00:00"));
  assert.deepEqual(
    stateOf(pending).temporalCaptures.map((capture) => capture.boundaryMs),
    [0, 5_000, 8_000],
  );
  // 1 s still uses the start capture; 6.5 s lies after the first Continue and before the second.
  assert.deepEqual(says(observe(runSession(pending), 12_000)), [
    "2026-10-04T16:00:01Z",
    "2026-10-05T09:00:01.500Z",
    "2026-10-06T07:00:03.500Z",
  ]);

  // A held storage acknowledgement keeps scene time at 2 ms while the Playroom observes 100 ms and 120 ms and continues
  // at each; the 110 ms handler then runs with the first Continue and the end of the script with the second.
  const held = runSession(
    await session(
      [
        'timer async 1 ms { save 2 as "k"\nsay getAbsoluteDateTime().toISO() }',
        "timer async 2 ms { say getAbsoluteDateTime().toISO() }",
        "timer async 110 ms { say getAbsoluteDateTime().toISO() }",
        "wait 200 ms",
        "say getAbsoluteDateTime().toISO()",
        "exit",
      ].join("\n"),
      { persistentScriptStorage: true },
    ),
  );
  observe(held, 100);
  assert.equal(stateOf(held).currentSessionTimeMs, 2);
  continueAt(held, START + 10_000, NEUTRAL);
  apply(held, (session) => session.observeTime(120, []));
  continueAt(held, START + 20_000, NEUTRAL);
  const write = held.session.view().foregroundAction;
  assert.ok(write?.kind === "storageWrite");
  const stored = apply(held, (session) =>
    session.completeAction({
      actionId: write.actionId,
      actionKind: "storageWrite",
      payload: { kind: "stored" },
    }),
  );
  assert.equal(stored.outcome.kind, "completed");
  // The main wait stood still for the millisecond the first block held, so it ends at 201 ms.
  observe(runSession(held), 201);
  assert.deepEqual(says(held), [
    iso(START + 2),
    iso(START + 2),
    iso(START + 10_010),
    iso(START + 20_081),
  ]);
});

test("the capture in force and the one an action was shown with are the last that apply, also at one boundary", () => {
  const capture = (boundaryMs: number, sinceEventSequence: number): RuntimeTemporalCapture => ({
    boundaryMs,
    sinceEventSequence,
    epochMs: START + boundaryMs,
    context: NEUTRAL,
  });
  // Two captures share the boundary 5 s: the one recorded later is in force from its event on.
  const captures = [capture(0, 0), capture(5_000, 3), capture(5_000, 7), capture(9_000, 9)];
  const at = (atMs: number) => captures.indexOf(temporalCaptureAt(captures, atMs));
  assert.deepEqual(
    [at(0), at(4_999), at(5_000), at(8_999), at(9_000), at(20_000)],
    [0, 0, 2, 2, 3, 3],
  );
  // Before the first boundary, which execution never reaches, the first capture.
  assert.equal(temporalCaptureAt(captures.slice(1), 1_000), captures[1]);
  const shown = (atMs: number, eventSequence: number) => {
    const found = temporalCaptureShownAt(captures, atMs, eventSequence);
    return found === undefined ? undefined : captures.indexOf(found);
  };
  assert.deepEqual(
    [
      shown(5_000, 2),
      shown(5_000, 3),
      shown(5_000, 6),
      shown(5_000, 7),
      shown(20_000, 8),
      shown(20_000, 9),
    ],
    [0, 1, 1, 2, 2, 3],
  );
  // An action requested before every capture the list still has was shown with none of them.
  assert.equal(temporalCaptureShownAt(captures.slice(1), 5_000, 2), undefined);
});

test("an open choice keeps the capture it was shown with through Continues, interrupts, and compaction", async () => {
  const shown = await session(
    'let day = askChoice [toDate("2026-10-04"), toDate("2026-10-05")]\nsay day\nexit',
  );
  // Continues at one boundary with nothing in between replace each other.
  continueAt(continueAt(shown, START + 10_000), START + 20_000);
  assert.equal(stateOf(shown).temporalCaptures.length, 1);
  runSession(shown);
  // Once the choice is shown, a Continue at the same boundary keeps its capture, and a further one replaces only the
  // new capture.
  continueAt(continueAt(shown, START + 30_000, NEUTRAL), START + 40_000, NEUTRAL);
  assert.equal(stateOf(shown).temporalCaptures.length, 2);
  assert.deepEqual(choiceTexts(shown), ["4-10-2026", "5-10-2026"]);
  // After the answer, the next Continue drops the choice's capture; later text uses the new presentation.
  continueAt(answer(shown, 1), START + 50_000, NEUTRAL);
  assert.equal(stateOf(shown).temporalCaptures.length, 1);
  assert.deepEqual(says(runSession(shown)), ["2026-10-05"]);

  // A choice suspended by a timer handler keeps its buttons through Continues during and after the interrupt.
  const suspended = runSession(
    await session(
      [
        "timer async 50 ms { wait 100 ms\nsay getAbsoluteDateTime().toISO() }",
        'let day = askChoice [toDate("2026-10-04")]',
        "say day",
        "say getAbsoluteDateTime().toISO()",
        "exit",
      ].join("\n"),
    ),
  );
  observe(suspended, 50);
  continueAt(suspended, START + 10_000, NEUTRAL);
  apply(suspended, (session) => session.observeTime(100, []));
  continueAt(suspended, START + 20_000, NEUTRAL);
  observe(suspended, 150);
  continueAt(suspended, START + 30_000, NEUTRAL);
  assert.deepEqual(choiceTexts(suspended), ["4-10-2026"]);
  assert.deepEqual(says(runSession(answer(suspended))), [
    iso(START + 20_050),
    "2026-10-04",
    iso(START + 30_000),
  ]);
});
test("without a clock the getters fail, and a Continue capture is checked before it is recorded", async () => {
  const noClock = runSession(await session("say getDate()\nexit", { wallClockMs: null }));
  assert.equal(noClock.session.view().failure?.code, "TSR064");
  const before = noClock.session.exportSave();
  const failed = noClock.session.recordContinueCapture({ wallClockMs: START });
  assert.equal(failed.outcome.kind, "invalidCapture");
  assert.equal(noClock.session.exportSave(), before);
  assert.deepEqual(failed.events, []);
  assert.equal(
    noClock.session.recordContinueCapture({ sleptMs: 1.5 }).outcome.kind,
    "invalidCapture",
  );

  const waiting = runSession(await session("wait 1 s\nexit"));
  const saved = waiting.session.exportSave();
  for (const capture of [
    null,
    {},
    { wallClockMs: 1.5 },
    { wallClockMs: START, extra: true },
    { wallClockMs: START, temporalContext: { zone: AMSTERDAM.zone } },
    { sleptMs: -1 },
    { sleptMs: 1.5 },
    { sleptMs: 1_000.00001 },
    { sleptMs: "1" },
    { sleptMs: Number.MAX_SAFE_INTEGER },
    { sleptMs: 1, wallClockMs: START },
  ]) {
    const outcome = waiting.session.recordContinueCapture(capture).outcome;
    assert.equal(outcome.kind, "invalidCapture", JSON.stringify(capture));
  }
  assert.equal(waiting.session.exportSave(), saved);
});

const HOUR_MS = 3_600_000;
const NOW = "getAbsoluteDateTime().toISO()";

/** Records that the device slept for `sleptMs` since the last observation. */
function sleep(current: Session, sleptMs: number): Session {
  const recorded = apply(current, (session) => session.recordContinueCapture({ sleptMs }));
  assert.equal(recorded.outcome.kind, "recorded");
  return current;
}

test("the time a device slept moves the moment on and no wait; work due before it was observed keeps its moment (#8560)", async () => {
  const waiting = runSession(await session(`wait 10 s\nsay ${NOW}\nexit`));
  observe(waiting, 4_000);
  sleep(sleep(waiting, 8 * HOUR_MS), HOUR_MS);
  assert.deepEqual(says(observe(waiting, 9_999)), [], "the wait stands where it stood");
  assert.deepEqual(says(observe(waiting, 10_000)), ["2026-10-05T01:00:10Z"]);

  const late = runSession(await session(`wait 1 s\nsay ${NOW}\nwait 10 s\nsay ${NOW}\nexit`));
  apply(late, (session) => session.observeTime(5_000, []));
  observe(runSession(sleep(late, 8 * HOUR_MS)), 11_000);
  assert.deepEqual(says(late), ["2026-10-04T16:00:01Z", "2026-10-05T00:00:11Z"]);
});

test("a session without a clock, or one that failed, records a sleep as nothing", async () => {
  const noClock = runSession(await session(`wait 1 s\nsay ${NOW}\nexit`, { wallClockMs: null }));
  observe(sleep(noClock, HOUR_MS), 1_000);
  assert.equal(noClock.session.view().failure?.code, "TSR064");
  assert.equal(
    noClock.session.recordContinueCapture({ sleptMs: HOUR_MS }).outcome.kind,
    "recorded",
  );
});
