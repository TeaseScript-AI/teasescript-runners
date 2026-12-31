import assert from "node:assert/strict";
import baseTest from "node:test";

import { mediaPlaybackProjection } from "../../../src/runtime/background/media-projection.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { tableSpan } from "../../../src/plan/table-spans.js";
import { loadBuild } from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { GeneratedTable } from "../../../src/plan/generated-table.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { expectedTest, fieldOf, playFixture } from "../../helpers/expected-play/expected-play.js";
import type { OperationTrace, PlayOperation, PlayStep } from "../../helpers/expected-play/trace.js";
import { waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Media beside a block (#3681) and a play's own cue and finish blocks (#3018), played as each case states its trace, and each operation's record but the state
// as its row states it, plainly and saved, restored and forked at every stop: a block started over a media wait
// parks it, and the wait's media releases it while the block runs, from a host report or the block's code; any other
// parked action stays.

const expected = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

/** A case's step: an operation, one made from the play so far, or `rest`, which plays the session to its end. */
type Step = PlayStep | { readonly kind: "rest" };

const run: PlayOperation = { kind: "run" };
const load = (mediaId: number, durationMs: number): PlayOperation => ({
  kind: "reportMediaLoad",
  mediaId,
  report: { kind: "loaded", durationMs },
});
const fail = (mediaId: number): PlayOperation => ({
  kind: "reportMediaLoad",
  mediaId,
  report: { kind: "failed" },
});
const press = (buttonId = 1): PlayOperation => ({ kind: "pressPermanentButton", buttonId });
const rest: Step = { kind: "rest" };

/** The state after the last operation of `before`, which a step reads. */
function lastState(before: readonly OperationTrace[]): PlainData {
  const last = before.at(-1);
  assert.ok(last !== undefined, "a step that reads the play comes after its first operation");
  return last.state;
}

/** The media the Playroom plays in `state`, as the session projects them from its background actions. */
function playing(state: PlainData) {
  const backgroundActions: unknown = fieldOf(state, "backgroundActions");
  return mediaPlaybackProjection({
    // EVIDENCE: invariant: a projected state's background actions are the session's, in today's shape, which the projection reads.
    backgroundActions: backgroundActions as Parameters<
      typeof mediaPlaybackProjection
    >[0]["backgroundActions"],
  });
}

/** The scene time `nowMs` observed, with media `end`'s progress at its end of range if given, read before it. */
function at(nowMs: number, end?: number): PlayStep {
  if (end === undefined) return { kind: "observeTime", nowMs, reports: [] };
  return (before) => {
    const item = playing(lastState(before)).find((shown) => shown.mediaId === end);
    assert.ok(item?.terminalProgressMs != null, `no end of ${end}`);
    return {
      kind: "observeTime",
      nowMs,
      reports: [{ mediaId: end, segment: item.segment, progressMs: item.terminalProgressMs }],
    };
  };
}

/** The scene time `nowMs` observed, with each media's progress `[mediaId, progressMs]` reported, read before it. */
function seen(nowMs: number, ...progress: (readonly [number, number])[]): PlayStep {
  return (before) => {
    const shown = playing(lastState(before));
    return {
      kind: "observeTime",
      nowMs,
      reports: progress.map(([mediaId, progressMs]) => ({
        mediaId,
        segment: shown.find((item) => item.mediaId === mediaId)!.segment,
        progressMs,
      })),
    };
  };
}

/**
 * The driver after a case's `given` steps, as a host plays a session on from where it waits to its end: a run where it
 * can run and after each observation it made, a delay's deadline, a media's load and then its end; `null` once ended.
 */
function restOf(given: number) {
  return (before: readonly OperationTrace[]): PlayOperation | null => {
    const last = before.at(-1)!;
    const state = last.state;
    const status = fieldOf(state, "status");
    if (status === "halted" || status === "failed") return null;
    if (before.length > given && last.operation.kind === "observeTime") return run;
    if (status === "ready" || status === "running") return run;
    assert.equal(status, "waiting", "the rest of a play waits");
    const action = fieldOf(state, "foregroundAction");
    const now = fieldOf(state, "currentSessionTimeMs");
    assert.ok(typeof now === "number");
    if (fieldOf(action, "kind") === "delay") {
      const deadline = fieldOf(action, "deadlineMs");
      assert.ok(typeof deadline === "number");
      return { kind: "observeTime", nowMs: deadline, reports: [] };
    }
    assert.equal(
      fieldOf(action, "kind"),
      "mediaPlayback",
      "the rest of a play waits on a delay or media",
    );
    const mediaId = fieldOf(action, "mediaId");
    const item = playing(state).find((shown) => shown.mediaId === mediaId);
    assert.ok(item !== undefined && typeof mediaId === "number");
    if (!item.loaded) return load(mediaId, 1000);
    return {
      kind: "observeTime",
      nowMs: now + item.terminalProgressMs! - item.reportedProgressMs,
      reports: [{ mediaId, segment: item.segment, progressMs: item.terminalProgressMs! }],
    };
  };
}

/** What an operation shows: its outcome unless accepted, says, media and wait completions, warnings, an exit. */
function traced({ events, outcome }: OperationTrace): string[] {
  const shown: string[] = [];
  const kind = fieldOf(outcome, "kind");
  if (kind !== undefined && kind !== "accepted" && kind !== "observed") shown.push(String(kind));
  for (const event of Array.isArray(events) ? events : []) {
    const settlement = fieldOf(event, "settlement");
    switch (fieldOf(event, "kind")) {
      case "say":
        shown.push(String(fieldOf(event, "text")));
        break;
      case "developerWarning":
        shown.push(String(fieldOf(event, "code")));
        break;
      case "exit":
        shown.push("exit");
        break;
      case "actionCompleted":
        if (fieldOf(settlement, "actionKind") === "mediaPlayback")
          shown.push(`wait ${String(fieldOf(settlement, "outcome"))}`);
        else if (fieldOf(settlement, "actionKind") === "media")
          shown.push(
            `media ${String(fieldOf(settlement, "mediaId"))} ${String(fieldOf(settlement, "settlementKind"))}`,
          );
        else if (fieldOf(settlement, "actionKind") === "timer")
          shown.push(`timer ${String(fieldOf(settlement, "settlementKind"))}`);
    }
  }
  return shown;
}

/** What a running block holds parked after an operation: `null` with no block running. */
function interruption({ interrupt }: OperationTrace): string | null {
  if (fieldOf(interrupt, "atMs") === null) return null;
  const action = fieldOf(interrupt, "action");
  return action === null ? "nothing" : String(fieldOf(action, "kind"));
}

/** The warnings a fixture's compile gives: none at a media handle's `state`, which r4-529 types (V30 §22). */
const WARNINGS: Readonly<Record<string, readonly string[]>> = { "media-block-handle": [] };

/**
 * Fixture `name` played by `steps`, its records but their states checked against the test's next row, plainly and
 * saved, restored and forked at every stop; its trace, which ends halted. After an operation that changed what a block
 * holds parked, the trace notes it: `parked` and its kind, or `nothing` (a block that parked nothing, or whose wait was
 * released in the operation that started it), `released`, or `returned`.
 */
async function played(name: string, steps: readonly Step[]): Promise<string> {
  const given = steps.filter((step): step is PlayStep => step !== rest);
  const played = await playFixture(name, {
    fresh: FRESH,
    operations: given,
    ...(steps.at(-1) === rest ? { more: restOf(given.length) } : {}),
    continued: true,
    holds: "records-without-state",
    warnings: WARNINGS[name] ?? [],
  });
  assert.equal(played.ending, "halted", `${name}: its play ends`);
  const trace: string[] = [];
  let parked: string | null = null;
  for (const operation of played.operations) {
    trace.push(...traced(operation));
    const now = interruption(operation);
    if (now !== parked)
      trace.push(now === null ? "returned" : parked === null ? `parked ${now}` : `released`);
    parked = now;
  }
  return trace.join(", ");
}

/** `media-block-wait` up to its blocking play: media 1 loaded, its 2 s waited, media 2 requested at 2 s. */
const TONE: readonly Step[] = [run, load(1, 100_000), run, at(2000), run];
/** `media-block-stops` up to its first wait: the music (media 1) and the looping video (media 2) loaded. */
const LOOPS: readonly Step[] = [run, load(1, 100_000), run, load(2, 100_000), run];
/** `media-block-stops` up to its blocking audio, media 4, requested at 2 s, after the voice (media 3) loaded. */
const STOPS_TONE: readonly Step[] = [...LOOPS, at(1000), run, load(3, 100_000), run, at(2000), run];
/** `media-block-stops` up to its blocking video, media 6, requested at 4 s and loaded, after the clip (media 5). */
const FILM: readonly Step[] = [
  ...STOPS_TONE,
  load(4, 1000),
  at(3000, 4),
  run,
  load(5, 100_000),
  run,
  at(4000),
  run,
  load(6, 5000),
];

/** Each case: its fixture, what it plays, its steps and its trace. */
const ROWS: readonly (readonly [string, string, readonly Step[], string])[] = [
  [
    "media-block-wait",
    "a load reported first at a press's time settles the load wait: the press is refused until a run, then its block parks the next wait",
    [run, at(500), load(1, 100_000), press(), run, press(), run, rest],
    "wait loaded, executionPending, pressed, block entered, parked delay, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "a press first at a load's time: the report is refused until the block parks the load wait, which the report then releases",
    [run, at(500), press(), load(1, 100_000), run, load(1, 100_000), rest],
    "pressed, executionPending, block entered, parked mediaPlayback, wait loaded, released, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "a load during the block releases the parked load wait, and main goes on past the play at the block's return",
    [run, at(500), press(), run, at(800), load(1, 100_000), rest],
    "pressed, block entered, parked mediaPlayback, wait loaded, released, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "a load wait the block did not see settle waits again at its return, then its load settles it",
    [run, at(500), press(), run, at(1500), run, load(1, 100_000), rest],
    "pressed, block entered, parked mediaPlayback, block returned, returned, wait loaded, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "a load that leaves nothing to play, during the block, warns and releases the parked load wait as failed",
    [run, at(500), press(), run, load(1, 0), rest],
    "pressed, block entered, parked mediaPlayback, TSW013, media 1 stopped, wait failed, released, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "a failed load during the block releases the parked load wait as failed",
    [run, at(500), press(), run, fail(1), rest],
    "pressed, block entered, parked mediaPlayback, TSW013, media 1 stopped, wait failed, released, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "a failed load after the block's return settles the load wait that waited again",
    [run, at(500), press(), run, at(1500), run, fail(1), rest],
    "pressed, block entered, parked mediaPlayback, block returned, returned, TSW013, media 1 stopped, wait failed, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "a press first at a failed load's time: the report is refused until the block parks the load wait, which it then releases as failed",
    [run, at(500), press(), fail(1), run, fail(1), rest],
    "pressed, executionPending, block entered, parked mediaPlayback, TSW013, media 1 stopped, wait failed, released, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "background media that ended before a press leaves the block only the wait to park",
    [run, load(1, 300), run, at(400, 1), at(500), press(), run, rest],
    "wait loaded, media 1 finished, pressed, block entered, parked delay, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "background media that ends during the block leaves the parked wait parked",
    [run, load(1, 800), run, at(500), press(), run, at(800, 1), rest],
    "wait loaded, pressed, block entered, parked delay, media 1 finished, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "background media that ends after the block's return ends beside main's wait",
    [run, load(1, 1600), run, at(500), press(), run, at(1500), run, at(1600, 1), rest],
    "wait loaded, pressed, block entered, parked delay, block returned, returned, media 1 finished, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "background media that fails during the block warns and leaves the parked wait parked",
    [run, load(1, 5000), run, at(500), press(), run, fail(1), rest],
    "wait loaded, pressed, block entered, parked delay, TSW013, media 1 stopped, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "a blocking play's end observed first at a press's time settles its wait: the press is refused, and after main's exit finds the button gone",
    [...TONE, load(2, 1000), at(3000, 2), press(), run, press(), rest],
    "wait loaded, media 2 finished, wait finished, executionPending, root continued, exit, removedButton",
  ],
  [
    "media-block-wait",
    "a press first at a blocking play's end: the block starts over its wait, which the end then releases",
    [...TONE, load(2, 1000), at(3000), press(), at(3000, 2), run, rest],
    "wait loaded, pressed, block entered, media 2 finished, wait finished, parked nothing, block returned, root continued, exit, returned",
  ],
  [
    "media-block-wait",
    "a blocking play's end during the block releases its parked wait",
    [...TONE, load(2, 1200), at(2500), press(), run, at(3200, 2), rest],
    "wait loaded, pressed, block entered, parked mediaPlayback, media 2 finished, wait finished, released, block returned, root continued, exit, returned",
  ],
  [
    "media-block-wait",
    "a blocking play's wait the block did not see end waits again at its return and settles at the end",
    [...TONE, load(2, 3000), at(2500), press(), run, at(3500), run, rest],
    "wait loaded, pressed, block entered, parked mediaPlayback, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "a blocking play's load during the block leaves its parked wait parked",
    [...TONE, at(2500), press(), run, load(2, 2000), rest],
    "wait loaded, pressed, block entered, parked mediaPlayback, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "a blocking play loaded after the block's return ends its wait that waited again",
    [...TONE, at(2500), press(), run, at(3500), run, load(2, 1000), rest],
    "wait loaded, pressed, block entered, parked mediaPlayback, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-wait",
    "a blocking play's load that leaves nothing to play, during the block, warns and releases its parked wait as stopped",
    [...TONE, at(2500), press(), run, load(2, 0), rest],
    "wait loaded, pressed, block entered, parked mediaPlayback, TSW013, media 2 stopped, wait stopped, released, block returned, root continued, exit, returned",
  ],
  [
    "media-block-wait",
    "a blocking play's failed load before a press settles its wait, and main ends before the block",
    [...TONE, fail(2), press(), run, press(), rest],
    "wait loaded, TSW013, media 2 stopped, wait failed, executionPending, root continued, exit, removedButton",
  ],
  [
    "media-block-wait",
    "a blocking play's failed load during the block releases its parked wait as failed",
    [...TONE, at(2500), press(), run, fail(2), rest],
    "wait loaded, pressed, block entered, parked mediaPlayback, TSW013, media 2 stopped, wait failed, released, block returned, root continued, exit, returned",
  ],
  [
    "media-block-wait",
    "a blocking play's failed load after the block's return settles its wait that waited again",
    [...TONE, at(2500), press(), run, at(3500), run, fail(2), rest],
    "wait loaded, pressed, block entered, parked mediaPlayback, block returned, returned, TSW013, media 2 stopped, wait failed, root continued, exit",
  ],
  [
    "media-block-wait",
    "a blocking play's failure after its load, during the block, warns and releases its parked wait as stopped",
    [...TONE, load(2, 5000), at(2500), press(), run, fail(2), rest],
    "wait loaded, pressed, block entered, parked mediaPlayback, TSW013, media 2 stopped, wait stopped, released, block returned, root continued, exit, returned",
  ],
  [
    "media-block-timer",
    "a timer's expiry and a blocking play's end at one time: the timer, made first, goes first, and the end releases the wait its block parked",
    [run, load(1, 1000), at(1000, 1), run, rest],
    "timer finished, block entered, media 1 finished, wait finished, parked nothing, block returned, root continued, exit, returned",
  ],
  [
    "media-block-timer",
    "a blocking play's end during a timer's block releases its parked wait",
    [run, load(1, 1500), at(1000), run, at(1500, 1), rest],
    "timer finished, block entered, parked mediaPlayback, media 1 finished, wait finished, released, block returned, root continued, exit, returned",
  ],
  [
    "media-block-files",
    "a persistent button's block from another file parks a load wait, which a load during the block releases",
    [run, at(500), press(), run, load(1, 100_000), rest],
    "pressed, block entered, parked mediaPlayback, wait loaded, released, block returned, returned, media 2 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-files",
    "a persistent button's block from another file parks a blocking play's wait, which its end releases",
    [
      run,
      load(1, 100_000),
      run,
      at(2000),
      run,
      load(2, 1200),
      at(2500),
      press(),
      run,
      at(3200, 2),
      rest,
    ],
    "wait loaded, pressed, block entered, parked mediaPlayback, media 2 finished, wait finished, released, block returned, root continued, exit, returned",
  ],
  [
    "media-block-stops",
    "a block's stopAudio over a wait stops the background audio and leaves the wait parked",
    [...LOOPS, at(500), press(1), run, rest],
    "wait loaded, wait loaded, pressed, media 1 stopped, parked delay, returned, wait loaded, media 4 finished, wait finished, media 2 stopped, wait loaded, media 5 stopped, media 6 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-stops",
    "a block's stopAudio over an audio's load wait releases it as failed, its late load ignored",
    [...LOOPS, at(1000), run, press(1), run, load(3, 1000), rest],
    "wait loaded, wait loaded, pressed, media 1 stopped, media 3 stopped, wait failed, parked nothing, ignored, returned, media 4 finished, wait finished, media 2 stopped, wait loaded, media 5 stopped, media 6 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-stops",
    "a block's stopAudio over a blocking audio releases its wait as stopped",
    [...STOPS_TONE, load(4, 5000), at(2500), press(1), run, rest],
    "wait loaded, wait loaded, wait loaded, pressed, media 1 stopped, media 3 stopped, media 4 stopped, wait stopped, parked nothing, media 2 stopped, returned, wait loaded, media 5 stopped, media 6 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-stops",
    "a block's stopAudio over a blocking video leaves its wait parked",
    [...FILM, at(4500), press(1), run, rest],
    "wait loaded, wait loaded, wait loaded, media 4 finished, wait finished, media 2 stopped, wait loaded, media 5 stopped, pressed, media 1 stopped, media 3 stopped, parked mediaPlayback, returned, media 6 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-stops",
    "a block's Stage image over a wait stops the background video and leaves the wait parked",
    [...LOOPS, at(500), press(2), run, rest],
    "wait loaded, wait loaded, pressed, media 2 stopped, parked delay, returned, wait loaded, media 4 finished, wait finished, wait loaded, media 5 stopped, media 6 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-stops",
    "a block's Stage image over a blocking audio leaves its wait parked",
    [...STOPS_TONE, load(4, 5000), at(2500), press(2), run, rest],
    "wait loaded, wait loaded, wait loaded, pressed, media 2 stopped, parked mediaPlayback, returned, media 4 finished, wait finished, wait loaded, media 5 stopped, media 6 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-stops",
    "a block's Stage image over a video's load wait releases it as failed, its late load ignored",
    [...STOPS_TONE, load(4, 1000), at(3000, 4), run, press(2), run, load(5, 1000), rest],
    "wait loaded, wait loaded, wait loaded, media 4 finished, wait finished, media 2 stopped, pressed, media 5 stopped, wait failed, parked nothing, ignored, returned, media 6 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-stops",
    "a block's Stage image over a blocking video releases its wait as stopped",
    [...FILM, at(4500), press(2), run, rest],
    "wait loaded, wait loaded, wait loaded, media 4 finished, wait finished, media 2 stopped, wait loaded, media 5 stopped, pressed, media 6 stopped, wait stopped, parked nothing, root continued, exit, returned",
  ],
  [
    "media-block-handle",
    "a block's reads, pause() and stop() of music its function shares leave the function's parked wait parked",
    [run, load(1, 100_000), run, at(500), press(), run, rest],
    "wait loaded, pressed, running, paused, media 1 stopped, stopped, parked delay, returned, media 2 finished, wait finished, stopped, exit",
  ],
  [
    "media-block-handle",
    "a block's stop() of music its function shares leaves another audio's parked wait parked",
    [run, load(1, 100_000), run, at(1000), run, load(2, 5000), at(1500), press(), run, rest],
    "wait loaded, pressed, running, paused, media 1 stopped, stopped, parked mediaPlayback, returned, media 2 finished, wait finished, stopped, exit",
  ],
  [
    "media-block-inner",
    "a block's own plays over a blocking audio: the parked audio ends first and is released, then the block's video ends",
    [
      run,
      load(1, 1000),
      at(500),
      press(),
      run,
      load(2, 100_000),
      run,
      load(3, 2000),
      at(1000, 1),
      rest,
    ],
    "pressed, parked mediaPlayback, wait loaded, media 1 finished, wait finished, released, media 3 finished, wait finished, block returned, returned, wait loaded, media 4 stopped, media 5 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-inner",
    "a block's own plays over a blocking audio: the block's video ends first, and the audio's wait waits again",
    [
      run,
      load(1, 5000),
      at(500),
      press(),
      run,
      load(2, 100_000),
      run,
      load(3, 1000),
      at(1500, 3),
      run,
      rest,
    ],
    "pressed, parked mediaPlayback, wait loaded, media 3 finished, wait finished, block returned, returned, media 1 finished, wait finished, wait loaded, media 4 stopped, media 5 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-inner",
    "a block's own plays load and end over a parked wait, which stays parked",
    [
      run,
      load(1, 1000),
      at(1000, 1),
      run,
      at(1500),
      press(),
      run,
      load(2, 100_000),
      run,
      load(3, 1000),
      at(2500, 3),
      rest,
    ],
    "media 1 finished, wait finished, pressed, parked delay, wait loaded, media 3 finished, wait finished, block returned, returned, wait loaded, media 4 stopped, media 5 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-inner",
    "a block's video replaces a video whose load wait it parked, which it releases as failed",
    [
      run,
      load(1, 1000),
      at(1000, 1),
      run,
      at(2000),
      run,
      press(),
      run,
      load(3, 100_000),
      run,
      load(2, 1000),
      rest,
    ],
    "media 1 finished, wait finished, pressed, parked mediaPlayback, wait loaded, media 2 stopped, wait failed, released, ignored, media 4 finished, wait finished, block returned, returned, media 5 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-inner",
    "a block's video replaces a blocking video whose wait it parked, which it releases as stopped",
    [
      run,
      load(1, 1000),
      at(1000, 1),
      run,
      at(2000),
      run,
      load(2, 100_000),
      run,
      at(3000),
      run,
      load(3, 5000),
      at(3500),
      press(),
      run,
      load(4, 100_000),
      run,
      rest,
    ],
    "media 1 finished, wait finished, wait loaded, media 2 stopped, pressed, parked mediaPlayback, wait loaded, media 3 stopped, wait stopped, released, media 5 finished, wait finished, block returned, root continued, exit, returned",
  ],
  [
    "media-block-call",
    "a block above main's call of a function that plays calls it too: main's play ends first and is released",
    [run, load(1, 1000), at(500), press(), run, load(2, 2000), at(1000, 1), rest],
    "pressed, parked mediaPlayback, media 1 finished, wait finished, released, media 2 finished, wait finished, block returned, root continued, exit, returned",
  ],
  [
    "media-block-call",
    "a block above main's call of a function that plays calls it too: the block's play ends first",
    [run, load(1, 5000), at(500), press(), run, load(2, 1000), at(1500, 2), run, rest],
    "pressed, parked mediaPlayback, media 2 finished, wait finished, block returned, returned, media 1 finished, wait finished, root continued, exit",
  ],
  [
    "media-block-leave",
    "a block's goto over a blocking play's parked wait discards it, stops the timer, and the music plays on",
    [run, load(1, 100_000), run, load(2, 5000), at(500), press(1), run, rest],
    "wait loaded, pressed, timer stopped, next, exit",
  ],
  [
    "media-block-leave",
    "a block's exit over a blocking play's parked wait ends the session with only its exit",
    [run, load(1, 100_000), run, load(2, 5000), at(500), press(2), run],
    "wait loaded, pressed, exit",
  ],
  [
    "media-cue-failure",
    "a source that fails to load warns, stops with no cue or finish, and its wait ends failed, blocking or async",
    [run, fail(1), run, fail(2), rest],
    "TSW013, media 1 stopped, wait failed, TSW013, media 2 stopped, wait failed, stopped null null, exit",
  ],
  [
    "media-cue-pass",
    "two passes run their start, timed and end cues each, every block reading its own handle, then the finish once",
    // The first pass ends at 2000.25 ms, between two whole milliseconds (#5009).
    [run, load(1, 2000), run, seen(0, [1, 0]), run, seen(4000.5, [1, 4000]), run, rest],
    "wait loaded, start 0 seconds, one, end 2 seconds, start 0 seconds, one, media 1 finished, end 4 seconds, finish finished, exit",
  ],
  [
    "media-cue-compact",
    "a repeating play's compact block runs at the end of each pass",
    [run, load(1, 1000), run, seen(3500, [1, 3500]), run, rest],
    "wait loaded, again, again, again, exit",
  ],
  [
    "media-cue-own",
    "a cue in a function stores its own handle's volume, and a video's cue shows an image that stops the video and so ends its wait",
    [
      run,
      load(1, 60_000),
      run,
      load(2, 60_000),
      seen(1000, [1, 1000], [2, 1000]),
      run,
      seen(2000, [1, 2000], [2, 2000]),
      run,
    ],
    "wait loaded, quiet, media 2 stopped, wait stopped, after video 0.25, exit",
  ],
  [
    "media-cue-self-record",
    "a cue's handle in its region's record is read by the timer it starts, which runs after the cue, as the compact block's queued passes do",
    [
      run,
      load(1, 10_000),
      run,
      load(2, 1000),
      run,
      seen(1000, [1, 1000], [2, 1000]),
      run,
      seen(4000, [1, 4000], [2, 4000]),
      seen(6500, [1, 6500], [2, 6500]),
      run,
      rest,
    ],
    "wait loaded, wait loaded, parked delay, timer finished, cue running, tick, timer 6 seconds, tick, tick, tick, tick, tick, returned, exit",
  ],
  [
    "media-cue-exit",
    "after a goto, a waiting cue reads its own handle, then an unnamed play's finish queued behind it runs exit",
    [
      run,
      load(1, 60_000),
      run,
      load(2, 2000),
      run,
      seen(1000, [1, 1000], [2, 1000]),
      run,
      seen(2500, [1, 2500], [2, 2000]),
      seen(4000, [1, 4000]),
      run,
    ],
    "wait loaded, wait loaded, parked delay, media 2 finished, cue running, finish, exit, returned",
  ],
  [
    "media-video-null",
    "a late sample ends a video past its range while main waits, and its finish runs at the boundary after the next video play, waiting once",
    [run, load(1, 5000), run, seen(0, [1, 0]), at(2000), seen(2000, [1, 2000]), run, at(2100), run],
    "wait loaded, media 1 finished, TSW011, media 2 stopped, finish, parked nothing, finish done, after, exit, returned",
  ],
  [
    "media-late-stop-audio",
    "a late sample ends audio past its range while main waits: the stopAudio after it commits that end, and the finish runs before the next statement",
    [run, load(1, 5000), run, seen(0, [1, 0]), at(2000), seen(2000, [1, 2000]), run],
    "wait loaded, media 1 finished, finish, after, exit",
  ],
  [
    "media-late-failure",
    "a failure report after a late sample ended the audio warns and keeps its queued finish",
    [run, load(1, 5000), run, seen(0, [1, 0]), at(2000), seen(2000, [1, 2000]), fail(1), run],
    "wait loaded, TSW013, media 1 finished, finish, after, exit",
  ],
  [
    "media-cue-failure-running",
    "a failure report while a cue waits over the blocking play drops its queued cue, releases the parked wait, and the cue goes on",
    [
      run,
      load(1, 60_000),
      seen(1000, [1, 1000]),
      run,
      seen(3000, [1, 3000]),
      fail(1),
      at(6000),
      run,
    ],
    "parked mediaPlayback, TSW013, media 1 stopped, wait stopped, released, cue ends, after, exit, returned",
  ],
  [
    "media-cue-stops",
    "stopAudio in a timer's block drops a cue queued behind it, and the finish never runs",
    [run, load(1, 60_000), run, seen(400, [1, 400]), run, seen(500, [1, 500]), at(600), run, rest],
    "wait loaded, timer finished, parked delay, media 1 stopped, stopped, returned, exit",
  ],
  [
    "media-cue-shared",
    "stop() on finished media drops its queued cue and finish, which capture the function's local",
    [run, load(1, 1000), run, seen(400, [1, 400]), run, at(1200, 1), run, at(1300), run, rest],
    "wait loaded, timer finished, parked delay, media 1 finished, finished 1 second, returned, exit",
  ],
  [
    "media-cue-settled",
    "the blocks of two settled plays run in due order, each reading its own call's parameter",
    [run, load(1, 1000), run, load(2, 1000), run, seen(5000, [1, 1000], [2, 1000]), run, rest],
    "wait loaded, wait loaded, timer finished, parked nothing, media 1 finished, media 2 finished, cue 1, cue 2, finish 1, finish 2, returned, exit",
  ],
  [
    "media-cue-two-plays",
    "two plays' blocks queued behind a timer's block run in due order: the other play's cue, then the settled play's cue and finish",
    [
      run,
      load(1, 1000),
      run,
      load(2, 10_000),
      run,
      seen(1500, [1, 1000], [2, 1500]),
      at(2000),
      run,
      rest,
    ],
    "wait loaded, wait loaded, timer finished, parked nothing, media 1 finished, b cue, a cue, a finish, returned, exit",
  ],
];

for (const [name, what, steps, trace] of ROWS)
  expected(`${name}: ${what}, plainly and saved, restored and forked at every stop`, async () => {
    assert.equal(await played(name, steps), trace);
  });

test("a play whose blocks do not fit its code is a defect at its entry: a swapped cue, another instruction's operand place, no records, with or without blocks, a record without the shared variable", async () => {
  type Play = Parameters<GeneratedLibrary["playMedia"]>;
  const cases: [string, string, (args: Play, rt: GeneratedLibrary) => Play, RegExp][] = [
    [
      "media-cue-pass",
      "its first two cues' functions swapped",
      ([constant, ...rest]) => [
        {
          ...constant,
          cues: constant.cues.map((cue, i) =>
            i < 2 ? { ...cue, functionId: constant.cues[1 - i]!.functionId } : cue,
          ),
        },
        ...rest,
      ],
      /The place 0 is no playMedia of the media, operands and blocks its constant gives/u,
    ],
    ...(["media-cue-pass", "media-start"] as const).map(
      (name): [string, string, (args: Play, rt: GeneratedLibrary) => Play, RegExp] => [
        name,
        "no list of records, the eight operands of earlier code generated for interface 9",
        ([constant, place, file, repeat, startAt, endAt, volume, offsets], rt) => {
          // EVIDENCE: test-only: the entry's operands as earlier generators of interface 9 passed them, without the list.
          const untyped = rt.playMedia as (...args: unknown[]) => void;
          untyped(constant, place, file, repeat, startAt, endAt, volume, offsets);
          throw new Error("The entry took a play without its list.");
        },
        /The play at place \d+ gives no list of the records its blocks share/u,
      ],
    ),
    [
      "media-cue-pass",
      "`null` for its records",
      ([constant, place, file, repeat, startAt, endAt, volume, offsets], rt) => {
        // EVIDENCE: test-only: the entry's operands as generated code passes them, a `null` in the place of the list.
        const untyped = rt.playMedia as (...args: unknown[]) => void;
        untyped(constant, place, file, repeat, startAt, endAt, volume, offsets, null);
        throw new Error("The entry took `null` for its records.");
      },
      /The play at place 0 gives no list of the records its blocks share/u,
    ],
    [
      "media-cue-shared",
      "a new record for its function's scope",
      ([constant, place, file, repeat, startAt, endAt, volume, offsets], rt) => [
        constant,
        place,
        file,
        repeat,
        startAt,
        endAt,
        volume,
        offsets,
        [rt.scope()],
      ],
      /The media at place \d+ gives at 0 no record binding 'note'/u,
    ],
  ];
  for (const [name, label, change, message] of cases) {
    const fixture = await waitingFixture(name);
    const program: typeof fixture.program = (rt) =>
      fixture.program({ ...rt, playMedia: (...args) => rt.playMedia(...change(args, rt)) });
    const session = createFreshGeneratedSession(loadBuild(fixture.table, program), FRESH);
    assert.throws(() => session.run(), message, label);
  }
  // A row of the next instruction with the file operand's span, which the play's `K.file` then names.
  const fixture = await waitingFixture("media-cue-pass");
  const play = fixture.plan.instructions[0];
  if (play?.kind !== "playMedia") throw new Error("media-cue-pass begins with its play.");
  const { places } = fixture.table;
  const operand = { instruction: 1, span: tableSpan(play.file.span) };
  const table = { ...fixture.table, places: [...places, operand] } satisfies GeneratedTable;
  const program: typeof fixture.program = (rt) =>
    fixture.program({
      ...rt,
      playMedia: (constant, ...rest) => rt.playMedia({ ...constant, file: places.length }, ...rest),
    });
  const session = createFreshGeneratedSession(loadBuild(table, program), FRESH);
  assert.throws(
    () => session.run(),
    /The place 0 is no playMedia of the media, operands and blocks its constant gives/u,
  );
});

test("the generator's code passes the list at a play without blocks, which the entry requires", async () => {
  const plan = compileValidPlan('let m = playAudio async "a.mp3"\nplayVideo "b.mp4"\nexit');
  const session = createFreshGeneratedSession(
    await loadPlay(plan, generateJavaScript(plan)),
    FRESH,
  );
  session.run();
  session.reportMediaLoad(1, { kind: "loaded", durationMs: 1000 });
  session.run();
  const { state } = session.inspectState();
  // Past the async play, at the blocking video's wait.
  assert.deepEqual(
    [state.status, state.foregroundAction?.kind, state.nextMediaId],
    ["waiting", "mediaPlayback", 3],
  );
});
test("the build load gives all blocks of one play one list of the variables they share (#3953)", async () => {
  const source =
    'function scene {\n  let v = 1\n  playAudio async "a.mp3" {\n    at 0 ms { say "${v}", instant }\n' +
    '    at 1 ms { say "${v}", instant }\n  }\n}\nscene()\nexit';
  const plan = compileValidPlan(source);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const play = plan.instructions.find((instruction) => instruction.kind === "playMedia");
  assert.ok(play?.kind === "playMedia" && play.cues.length === 2);
  const lists = new Set(play.cues.map((cue) => build.captured.get(cue.functionId)));
  assert.equal(lists.size, 1);
  // Two cues sharing one name hold one list of one entry, not a copy per cue.
  assert.equal(
    [...lists].reduce((entries, list) => entries + (list?.length ?? 0), 0),
    1,
  );
});
