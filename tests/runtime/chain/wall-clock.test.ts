import assert from "node:assert/strict";

import type { WallObservation } from "../../helpers/generated-play/play.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import {
  type ExpectedTrace,
  expectedTest,
  fieldOf,
  playFixture,
} from "../../helpers/expected-play/expected-play.js";
import { WAITING_FIXTURES } from "../../helpers/generated-waiting/waiting-side.js";

// A Playroom's clock observes wall-clock times, not deadlines: a session of generated code observed at these schedules'
// ticks must play as its row states, whether the observed time is behind the next deadline, past it, ahead of the scene
// time when a run starts, or past the session's end; also saved and continued at each stop.

const test = expectedTest(import.meta.url);
/** Ticks between, at and past the fixtures' deadlines (1 ms to 2 s waits and reading times), and one past them all. */
const TICKS = [[700, 1_900, 350, 4_100], [30_000]] as const;
/** More answers than any selected fixture gives, so that each of their plays reaches the session's end. */
const ANSWERS = 100;
/** Settled actions that are no foreground action, so no answer (`completesForegroundAction`). */
const BESIDE = new Set<PlainData | undefined>(["timer", "media", "permanentButton"]);

/**
 * What each observation of `trace` met, read from the state before it, the answers it gave and the state after it: the
 * comparison's clock (`Play`) classified its ticks so, asking the session's view whether it could run where this asks
 * for a running session.
 */
function observations(trace: ExpectedTrace): Set<WallObservation> {
  const met = new Set<WallObservation>();
  let before = fieldOf(trace.start, "status");
  for (const { operation, events, state } of trace.operations) {
    const status = fieldOf(state, "status");
    if (operation.kind === "observeTime") {
      const answers = (Array.isArray(events) ? events : []).filter(
        (event) =>
          fieldOf(event, "kind") === "actionCompleted" &&
          !BESIDE.has(fieldOf(fieldOf(event, "settlement"), "actionKind")),
      ).length;
      const [current, observed] = ["currentSessionTimeMs", "observedSessionTimeMs"].map((key) =>
        fieldOf(state, key),
      );
      if (before === "ready") met.add("before the first run");
      else if (before === "halted" || before === "failed") met.add("after the end");
      else if (answers === 0) met.add("between deadlines");
      else if (
        status === "running" &&
        typeof current === "number" &&
        typeof observed === "number" &&
        current < observed
      )
        met.add("ahead of a run");
    }
    before = status;
  }
  return met;
}

test("each waiting fixture selected for wall-clock replay, observed as a wall clock does, plays as its row states to its end, also saved and continued at each stop", async () => {
  const seen = new Set<WallObservation>();
  // Of the media fixtures, `media-controls` alone: repeating playback across timed waits; the rest have their own plays.
  for (const [name, , fresh] of WAITING_FIXTURES.filter(
    ([fixture]) => !fixture.startsWith("media-") || fixture === "media-controls",
  ))
    for (const ticksMs of TICKS) {
      const label = `${name} ${JSON.stringify(fresh)} ${ticksMs.join(",")}`;
      const played = await playFixture(name, {
        fresh,
        record: { answers: ANSWERS, clock: { ticksMs } },
        continued: true,
      });
      assert.ok(played.ending === "halted" || played.ending === "failed", label);
      // Source and fresh options identify the fixture. The first tick identifies its schedule.
      assert.deepEqual(
        played.operations[0]?.operation,
        { kind: "observeTime", nowMs: ticksMs[0], reports: [] },
        label,
      );
      const met = observations(played);
      assert.ok(met.has("before the first run") && met.has("after the end"), label);
      for (const kind of met) seen.add(kind);
    }
  assert.deepEqual([...seen].sort(), [
    "after the end",
    "ahead of a run",
    "before the first run",
    "between deadlines",
  ]);
});
