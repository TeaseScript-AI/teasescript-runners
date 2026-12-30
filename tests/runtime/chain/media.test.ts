import assert from "node:assert/strict";
import { testPlace } from "../../helpers/resume-place.js";

import { loadBuild } from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { MAX_RUNTIME_SESSION_TIME_MS } from "../../../src/runtime/snapshot/state.js";
import {
  expectedTest,
  fieldOf,
  fixturePlay,
  lastFailure,
  playFixture,
} from "../../helpers/expected-play/expected-play.js";
import { apply, type PlayOperation } from "../../helpers/expected-play/trace.js";
import { PlayHost } from "../../helpers/generated-play/fixtures.js";
import { projectRecord } from "../../helpers/generated-play/record.js";
import {
  loadPlanned,
  waitingFixture,
  waitingSide,
} from "../../helpers/generated-waiting/waiting-side.js";
import { canonicalText } from "../../helpers/runtime-state-comparison.js";
import { sameOrdered } from "./stop-state.js";

// Audio and video in a session of generated code (`src/runtime/entries/media.ts`): the listed media plays, plainly
// and, where a test says so, saved, restored and forked at every stop; then host operations the play does not make
// (load failures, early reports, malformed reports and observations), each script played as its row states it, and
// each listed malformed input refused as stated, changing nothing.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

test("a stopped play plays as its row states, plainly and saved, restored and forked at every stop, and a negative start fails at its operand", async () => {
  const stopped = await playFixture("media-stop", {
    fresh: FRESH,
    warnings: WARNINGS["media-stop"] ?? [],
    record: { answers: 20 },
    continued: true,
  });
  assert.equal(stopped.ending, "halted");
  // `media-fault`'s default play, its row in `expected/fixtures.json`, fails on the fourth line (zero-based 3).
  const shown = lastFailure(await fixturePlay(["media-fault", 5, FRESH]));
  assert.deepEqual([shown?.code, shown?.line], ["TSR050", 3]);
});

/** A malformed host input, which no row holds (a string media ID, a `NaN`), and the refusal it gives. */
interface Malformed {
  readonly malformed:
    | { readonly kind: "observeTime"; readonly nowMs: unknown; readonly reports: unknown }
    | { readonly kind: "reportMediaLoad"; readonly mediaId: unknown; readonly report: unknown };
  readonly refusal: { readonly kind: string; readonly message: string };
}

/** A step of a script: an operation of its row, or a malformed input. */
type Step = PlayOperation | Malformed;

const LOAD_REFUSAL = {
  kind: "invalidReport",
  message:
    "A media load report needs a media ID and plain data { kind: 'loaded', durationMs } with a finite non-negative duration, or { kind: 'failed' }.",
};
const TIME_REFUSAL = {
  kind: "invalidObservation",
  message: `Time observation must be a finite number from 0 through ${MAX_RUNTIME_SESSION_TIME_MS}.`,
};
const SAMPLES_REFUSAL = {
  kind: "invalidObservation",
  message:
    "Media progress reports must be a plain-data list of { mediaId, segment, progressMs } with a positive media ID, a non-negative segment, and a finite non-negative progress.",
};

/** The warnings a fixture's compile gives: a media handle's property, known only when the script runs (V30 §22). */
const WARNINGS: Readonly<Record<string, readonly string[]>> = {
  "media-start": ["TSV043", "TSV043"],
  "media-controls": ["TSV043"],
  "media-stop": [],
};

/**
 * Fixture `name`'s `script`, played as its row states, then plainly, restored, restored and forked, and forked at
 * every stop with each malformed input in place: refused as stated, in order, with the record unchanged; each later
 * record the row's. The outcomes' kinds in the script's order, `null` for a run's.
 */
async function scripted(name: string, script: readonly Step[]): Promise<(string | null)[]> {
  const operations = script.filter((step): step is PlayOperation => !("malformed" in step));
  const warnings = WARNINGS[name] ?? [];
  const fixture = await waitingFixture(name, warnings);
  const played = await playFixture(name, {
    fresh: FRESH,
    operations,
    continued: true,
    plan: fixture.plan,
  });
  const build = loadPlanned(fixture.plan, fixture.table, fixture.program);
  for (const continued of [
    {},
    { restoreAtStops: true },
    { restoreAtStops: true, forkRestored: true },
    { forkAtStops: true },
  ] as const) {
    const side = waitingSide(createFreshGeneratedSession(build, FRESH), build, continued);
    const host = new PlayHost();
    // In the trace's order: events, outcome, interrupt, calls, state.
    const record = (done: { readonly events: readonly unknown[]; readonly outcome: unknown }) => {
      const { events, outcome, interrupt, state } = projectRecord({
        events: done.events,
        outcome: done.outcome,
        ...side.state(),
      });
      const calls: unknown = JSON.parse(canonicalText(side.calls?.() ?? []));
      return { events, outcome, interrupt, calls, state };
    };
    let next = 0;
    for (const step of script) {
      const label = `${name} ${JSON.stringify(continued)}, ${JSON.stringify("malformed" in step ? step.malformed : step)}`;
      if ("malformed" in step) {
        const input = step.malformed;
        const before = record({ events: [], outcome: null });
        // EVIDENCE: fixture: a malformed host input a host outside TypeScript may give, which the session checks.
        const done =
          input.kind === "observeTime"
            ? side.observeTime(input.nowMs as number, input.reports as [])
            : side.reportMediaLoad(input.mediaId as number, input.report);
        sameOrdered(label, [step.refusal, []], [done.outcome, done.events]);
        sameOrdered(`${label}, the record after it`, before, record({ events: [], outcome: null }));
        continue;
      }
      const stated = played.operations[next]!;
      next += 1;
      const { operation: _operation, ...expected } = stated;
      sameOrdered(label, expected, record(apply(side, step, host)));
    }
  }
  let next = 0;
  return script.map((step) => {
    if ("malformed" in step) return step.refusal.kind;
    const kind = fieldOf(played.operations[next]?.outcome, "kind");
    next += 1;
    return kind === undefined ? null : String(kind);
  });
}

const run = { kind: "run" } as const;
const observe = (
  nowMs: number,
  reports: Extract<PlayOperation, { kind: "observeTime" }>["reports"] = [],
): PlayOperation => ({ kind: "observeTime", nowMs, reports });
const report = (mediaId: number, value: unknown): PlayOperation => ({
  kind: "reportMediaLoad",
  mediaId,
  report: value,
});
const loaded = (durationMs: number) => ({ kind: "loaded", durationMs });

test("load reports go as their row states: unknown, malformed, accepted, duplicate, failed before load, and early while a run is owed", async () => {
  assert.deepEqual(
    await scripted("media-start", [
      run,
      report(99, loaded(5_000)),
      {
        malformed: { kind: "reportMediaLoad", mediaId: 1, report: { kind: "loaded" } },
        refusal: LOAD_REFUSAL,
      },
      {
        malformed: { kind: "reportMediaLoad", mediaId: "1", report: loaded(5_000) },
        refusal: LOAD_REFUSAL,
      },
      report(1, loaded(10_000)),
      report(1, loaded(10_000)),
      run,
      report(2, loaded(1_000)),
      // The blocking play's progress passes its end at 1 s inside an observation to 1.5 s: its code is owed a run,
      // so a failure of the playing music waits for it, while the ended play's second load is ignored first.
      observe(500, [{ mediaId: 2, segment: 1, progressMs: 500 }]),
      observe(1_500, [{ mediaId: 2, segment: 1, progressMs: 1_500 }]),
      report(1, { kind: "failed", message: "gone" }),
      report(2, loaded(1_000)),
      run,
      report(4, { kind: "failed" }),
      run,
      report(5, loaded(10_000)),
      run,
    ]),
    [
      null,
      "unknownMedia",
      "invalidReport",
      "invalidReport",
      "accepted",
      "ignored",
      null,
      "accepted",
      "observed",
      "observed",
      "executionPending",
      "ignored",
      null,
      "accepted",
      null,
      "accepted",
      null,
    ],
  );
});

test("a load that leaves a play's range empty warns and stops it, as its row states", async () => {
  // `media-start`'s music plays from 1 s to 4 s, so a load of half a second leaves nothing to play (`TSW013`).
  const played = await playFixture("media-start", {
    fresh: FRESH,
    warnings: WARNINGS["media-start"] ?? [],
    operations: [run, report(1, loaded(500)), run],
    continued: true,
  });
  const { events, outcome } = played.operations[1]!;
  assert.equal(fieldOf(outcome, "kind"), "accepted");
  assert.ok(
    Array.isArray(events) &&
      events.some(
        (event) =>
          fieldOf(event, "kind") === "developerWarning" && fieldOf(event, "code") === "TSW013",
      ),
  );
});

test("observations go as their row states: a malformed batch or time changes nothing, unknown, stale, backward and equal samples, passes skipped to the next wait", async () => {
  const sample = (mediaId: number, segment: number, progressMs: number) => ({
    mediaId,
    segment,
    progressMs,
  });
  assert.deepEqual(
    await scripted("media-controls", [
      run,
      observe(200),
      report(1, loaded(3_000)),
      {
        malformed: {
          kind: "observeTime",
          nowMs: 700,
          reports: [sample(1, 0, 400), { mediaId: 1 }],
        },
        refusal: SAMPLES_REFUSAL,
      },
      { malformed: { kind: "observeTime", nowMs: Number.NaN, reports: [] }, refusal: TIME_REFUSAL },
      observe(800, [sample(1, 0, 500), sample(7, 0, 10)]),
      observe(900, [sample(1, 0, 500)]),
      observe(1_000, [sample(1, 0, 300)]),
      observe(25_000, [sample(1, 5, 100)]),
      run,
      observe(40_000),
      run,
    ]),
    [
      null,
      "observed",
      "accepted",
      "invalidObservation",
      "invalidObservation",
      "observed",
      "observed",
      "observed",
      "observed",
      null,
      "observed",
      null,
    ],
  );
});

test("a message handle's pause() fails at the call with TSR016", async () => {
  // (V30 §37: a handle has no other method; the fixture's parameter also takes a timer, which has `pause()`, so the call
  // is checked when it runs)
  const played = await playFixture("message-pause", { fresh: FRESH, warnings: ["TSV043"] });
  assert.equal(played.ending, "failed");
  assert.equal(played.failure?.code, "TSR016");
});
test("a play's constant that does not fit its code is a defect at its entry: a position without its cue, another await", async () => {
  const fixture = await waitingFixture("media-controls", WARNINGS["media-controls"]);
  type Play = Parameters<GeneratedLibrary["playMedia"]>;
  const cases: [string, (constant: Play[0], offsets: Play[7]) => [Play[0], Play[7]], RegExp][] = [
    [
      "a position without its cue",
      (constant) => [constant, [null]],
      /A play with 0 cues was given 1 positions/u,
    ],
    [
      "another await",
      (constant, offsets) => [{ ...constant, resume: testPlace(9) }, offsets],
      /names the resume place 9, not its own await/u,
    ],
  ];
  for (const [label, change, message] of cases) {
    const program: typeof fixture.program = (rt) =>
      fixture.program({
        ...rt,
        playMedia: (constant, place, file, repeat, startAt, endAt, volume, offsets, captures) => {
          const [changed, given] = change(constant, offsets);
          return rt.playMedia(
            changed,
            place,
            file,
            repeat,
            startAt,
            endAt,
            volume,
            given,
            captures,
          );
        },
      });
    const running = createFreshGeneratedSession(
      loadBuild(fixture.plan, fixture.table, program),
      FRESH,
    );
    assert.throws(() => running.run(), message, label);
  }
});
