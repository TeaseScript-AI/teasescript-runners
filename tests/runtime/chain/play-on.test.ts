import assert from "node:assert/strict";
import test from "node:test";

import type {
  GeneratedHostMove,
  GeneratedPlay,
  GeneratedPlayPoint,
} from "../../../src/runtime/chain/play-on.js";
import {
  createFreshGeneratedSession,
  type GeneratedRunResult,
  GeneratedRuntimeSession,
  playOn,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { RuntimeSessionError } from "../../../src/runtime/errors.js";
import { runtimeTimedWork } from "../../../src/runtime/operations/timed-work.js";
import { undisturbedEndMs } from "../../../src/runtime/background/media.js";
import type {
  PausableRandomControlOptions,
  RandomChoiceReceipt,
} from "../../../src/runtime/random/random-control.js";
import { built, receipts } from "./paused-draws.js";

// `playOn` (docs/runtime/EXECUTION.md#playing-on-without-playback): that a session it played stands as one played by
// the single operations with the same moves, that a refused move ends the call and a throwing host the session, and
// the sessions it takes, stops at or refuses.

const FRESH = { seed: 7, persistentScriptStorage: true } as const;

type Host = (point: GeneratedPlayPoint) => GeneratedHostMove | null;
/** One call as a host makes it: until `host` gives `null` or a move is refused. */
type Call = (
  session: GeneratedRuntimeSession,
  host: Host,
) => Pick<GeneratedPlay, "refusal"> & Given;
interface Given {
  readonly randomChoices: readonly RandomChoiceReceipt[];
}

const throughPlayOn: Call = (session, host) => {
  const played = playOn(session, host);
  assert.deepEqual(played.events, []);
  return { refusal: played.refusal, randomChoices: receipts(played) };
};

/** The same by `run` and the single operations, its reports worked out from the session's own reads. */
const byOperations: Call = (session, host) => {
  const randomChoices: RandomChoiceReceipt[] = [];
  const did = <R extends GeneratedRunResult>(result: R): R => {
    randomChoices.push(...receipts(result));
    return result;
  };
  for (;;) {
    did(session.run());
    const view = session.view();
    const media = view.backgroundActions.flatMap((action) =>
      action.kind === "media" ? [action.media] : [],
    );
    const move = host({
      status: view.status,
      failure: view.failure,
      currentSessionTimeMs: view.currentSessionTimeMs,
      foregroundAction: view.foregroundAction,
      forcedRandomChoices: view.forcedRandomChoices,
      timedWork: runtimeTimedWork(view),
      sounds: media.map((each) => ({
        mediaId: each.mediaId,
        loaded: each.loaded,
        endsAtMs:
          view.status === "failed"
            ? null
            : undisturbedEndMs(each, view.observedSessionTimeMs, Number.MAX_SAFE_INTEGER),
      })),
      buttons: session.permanentButtonProjection(),
    });
    if (move === null) return { refusal: null, randomChoices };
    if (move.kind === "observe") {
      const shown = session.mediaPlaybackProjection();
      const reports = media.flatMap(({ state, loaded, mediaId, segment, points }) => {
        if (state !== "running" || !loaded) return [];
        const last = points.at(-1)!;
        const played = last.progressMs + Math.max(0, move.nowMs - last.atMs);
        const end = shown.find((each) => each.mediaId === mediaId)!.terminalProgressMs;
        return [{ mediaId, segment, progressMs: Math.min(played, end ?? Infinity) }];
      });
      const { outcome } = did(session.observeTime(move.nowMs, reports));
      if (outcome.kind !== "observed") return { refusal: outcome, randomChoices };
    } else if (move.kind === "load") {
      const { outcome } = did(session.reportMediaLoad(move.mediaId, move.report));
      if (outcome.kind !== "accepted") return { refusal: outcome, randomChoices };
    } else {
      const { outcome } = session.completeAction(move.request);
      if (outcome.kind !== "completed") return { refusal: outcome, randomChoices };
    }
  }
};

const answer = (
  action: NonNullable<GeneratedPlayPoint["foregroundAction"]>,
  payload: unknown,
): GeneratedHostMove => {
  return {
    kind: "complete",
    request: {
      actionId: action.actionId,
      actionKind: action.kind,
      ...(action.kind === "interaction" ? { interactionKind: action.interactionKind } : {}),
      payload,
    },
  };
};

/**
 * A host whose moves follow from the stop and from how often it was asked: it answers most asks and storage writes,
 * lets time pass at the others, to the next thing due, short of it or past it, and ends the call now and then, more
 * often while a button is there to press. An ended session's time passes once.
 */
function mover(first: number): Host {
  let asked = first;
  let ended = false;
  return ({ status, currentSessionTimeMs: now, foregroundAction: action, ...point }) => {
    asked += 1;
    if (status === "failed" || status === "halted") {
      if (ended) return null;
      ended = true;
      return { kind: "observe", nowMs: now + 2_000 };
    }
    const unloaded = point.sounds.find(({ loaded }) => !loaded);
    if (unloaded !== undefined)
      return {
        kind: "load",
        mediaId: unloaded.mediaId,
        report: { kind: "loaded", durationMs: 5_500.4 },
      };
    if (asked % (point.buttons.some(({ busy }) => !busy) ? 3 : 5) === 0) return null;
    if (asked % 4 > 0) {
      if (action?.kind === "storageWrite")
        return answer(action, { kind: asked % 7 === 0 ? "failed" : "stored" });
      if (action?.kind === "interaction")
        return answer(
          action,
          action.ui.kind === "choice"
            ? { kind: "selectedOption", optionIndex: asked % action.ui.options.length }
            : { kind: "activate" },
        );
    }
    const due = [
      ...point.timedWork.map(({ deadlineMs }) => deadlineMs),
      ...point.sounds.flatMap(({ endsAtMs }) => (endsAtMs === null ? [] : [endsAtMs])),
    ];
    const next = Math.max(now, Math.min(...due, now + 2_500));
    const until = [next, Math.floor((now + next) / 2), next, next + 1_300][asked % 4]!;
    return { kind: "observe", nowMs: until };
  };
}

interface Script {
  readonly source: string;
  readonly ends: "halted" | "failed";
  /** What the session stands at where a call ends, in one of its plays at least. */
  readonly standsAt: (session: GeneratedRuntimeSession) => boolean;
  readonly randomControl?: PausableRandomControlOptions;
}

const SCRIPTS: Readonly<Record<string, Script>> = {
  "sounds a timer's block pauses and resumes, one that ends inside the call, and a fault while one plays":
    {
      source: `let seen = [0]
let music = playAudio(file: "a.mp3", async: true, repeat: 40 times) {
    at 2 s { seen.add(1) }
}
wait 500 ms
music.pause()
timer(duration: 2 s, async: true, repeat: true, display: "hidden") {
    if music.state == "paused" { music.resume() } else { music.pause() }
}
playAudio "b.mp3"
for i in 1..=7 {
    wait 1700 ms
    say "at \${music.position}", instant
}
music.resume()
wait 100 ms
let bad = seen[99]
say "never \${bad}", instant
exit
`,
      ends: "failed",
      standsAt: (session) =>
        session.mediaPlaybackProjection().some(({ reportedProgressMs }) => reportedProgressMs! > 0),
    },
  "asks, chosen draws and presses between the calls": {
    source: `let presses = 0
let score = 0
let button = showPermanentButton "Add" { presses += 1 }
timer(duration: 3 s, async: true, repeat: true, display: "hidden") { score += presses }
for i in 1..=6 {
    let side = askChoice left: "Left", right: "Right"
    if side == "left" { wait 2 s }
    showButton "Next", timeout: 5 s
    score += randomInteger(1..6)
    say "score \${score}", instant
}
exit
`,
    ends: "halted",
    standsAt: (session) => session.view().forcedRandomChoices > 1,
    randomControl: { decide: () => ({ kind: "choose", outcome: { kind: "number", value: 5 } }) },
  },
  "storage writes, inside a call and beside a timer": {
    source: `let ticks = 0
timer(duration: 700 ms, async: true, repeat: true, display: "hidden") { ticks += 1 }
function keep(value) {
    save value as "last"
    wait 300 ms
    save ticks as "ticks"
    return load "last", default: 0
}
for i in 1..=6 {
    let got = keep(i)
    say "kept \${got}", instant
}
exit
`,
    ends: "halted",
    standsAt: (session) => session.view().foregroundAction?.kind === "storageWrite",
  },
  "calls, a goto out of them, operands held over waits and an exit in a block": {
    source: `let cells = [1, 2, 3, 4]
let laps = 0
label again
laps += 1
timer(duration: 1 s, async: true, repeat: true, persist: true, display: "hidden") {
    wait 200 ms
    laps += 10
    if laps > 90 { exit }
}
function slow(n) {
    wait 400 ms
    return n
}
cells[slow(1)] = slow(2) + slow(3)
for i in 1..=3 {
    wait 900 ms
    if laps < 40 and i == 2 { goto again }
}
let text = "x \${slow(1)} y \${cells[slow(1)]}"
say text, instant
wait 60 s
exit
`,
    ends: "halted",
    standsAt: (session) => session.callStack().length > 0,
  },
};

/** A play of `script`, call by call: the save after each, with what the host was handed and what the calls gave. */
async function played(
  script: Script,
  first: number,
  callOf: (call: number) => Call,
  turn: "live" | "restored" | "forked",
) {
  const build = await built(script.source, "release");
  const options = script.randomControl === undefined ? {} : { randomControl: script.randomControl };
  let session = createFreshGeneratedSession(build, FRESH, undefined, options);
  const move = mover(first);
  const points: GeneratedPlayPoint[] = [];
  const host: Host = (point) => {
    // Nothing the host is handed lets it write the session (ADR 0025).
    assert.ok(point.foregroundAction === null || Object.isFrozen(point.foregroundAction));
    points.push(point);
    return move(point);
  };
  const calls: { readonly save: string; readonly given: ReturnType<Call> }[] = [];
  let stood = false;
  for (let call = 0; call < 200; call += 1) {
    const given = callOf(call)(session, host);
    const save = session.exportSave();
    calls.push({ save, given });
    const { status } = session.standing();
    if (status === "halted" || status === "failed") return { calls, points, status, stood };
    stood ||= script.standsAt(session);
    if (turn === "restored") session = restoreGeneratedSession(build, save, undefined, options);
    if (turn === "forked") session = session.fork();
    const button = session.permanentButtonProjection().find(({ busy }) => !busy);
    if (button !== undefined && call % 2 === 0) session.pressPermanentButton(button.buttonId);
  }
  assert.fail("the play did not end in 200 calls");
}

for (const [name, script] of Object.entries(SCRIPTS))
  test(`playOn leaves the session the single operations leave, live, restored and forked: ${name}`, async () => {
    let stood = false;
    for (const first of [0, 1, 2]) {
      const want = await played(script, first, () => byOperations, "live");
      assert.equal(want.status, script.ends);
      stood ||= want.stood;
      const byTurns = (call: number) => (call % 2 === 0 ? throughPlayOn : byOperations);
      assert.deepEqual(await played(script, first, () => throughPlayOn, "live"), want, "live");
      for (const turn of ["restored", "forked"] as const)
        assert.deepEqual(await played(script, first, byTurns, turn), want, `by turns, ${turn}`);
    }
    assert.ok(stood, "no call ended where the script is about");
  });

const WAITS = "wait 1 s\nsay 1, instant\nwait 1 s\nexit";

test("a refused move ends the call with its outcome and changes nothing, and the session plays on", async () => {
  const build = await built(WAITS, "release");
  const moves: readonly (readonly [GeneratedHostMove, string])[] = [
    [{ kind: "observe", nowMs: Number.NaN }, "invalidObservation"],
    [{ kind: "load", mediaId: 9, report: { kind: "loaded", durationMs: 1 } }, "unknownMedia"],
    [{ kind: "complete", request: { actionId: 99, actionKind: "delay" } }, "unknownAction"],
  ];
  for (const [move, kind] of moves) {
    const session = createFreshGeneratedSession(build, FRESH);
    session.run();
    const before = session.exportSave();
    let asked = 0;
    const { refusal } = playOn(session, () => {
      asked += 1;
      return asked === 1 ? move : null;
    });
    assert.deepEqual([refusal?.kind, asked], [kind, 1]);
    assert.deepEqual(refusal, byOperations(session, () => move).refusal);
    assert.equal(session.exportSave(), before);
    const later = playOn(session, ({ status, currentSessionTimeMs }) =>
      status === "halted" ? null : { kind: "observe", nowMs: currentSessionTimeMs + 1_000 },
    );
    assert.deepEqual([later.refusal, session.standing().status], [null, "halted"]);
  }
});

/** A sound loaded at `startMs`, the samples `[atMs, progressMs]` reported of it, and the end a host is then offered. */
const ENDS: readonly {
  readonly startMs: number;
  readonly durationMs: number;
  readonly samples?: readonly (readonly [number, number | null])[];
  readonly endMs: number | null;
}[] = [
  // The rounded sum falls short of the end, then beyond it, then past a time the session has observed.
  { startMs: 1_234.9, durationMs: 1_000.1, endMs: 2_236 },
  { startMs: 0.3, durationMs: 999.7, samples: [[0.3 + 128.3, 128.3]], endMs: 1_000 },
  { startMs: 0, durationMs: 1_000, samples: [[1_200.25, null]], endMs: 1_201 },
  // The last sample is past the end, whose crossing lies after the millisecond it was reported in.
  {
    startMs: 0,
    durationMs: 1_000,
    samples: [
      [1_000.05, 999.91],
      [1_000.2, 1_000.3],
    ],
    endMs: 1_001,
  },
  // The sum is a millisecond late where whole numbers are two apart, and a search finds the end.
  { startMs: 1.5, durationMs: 2 ** 52 + 2, endMs: 2 ** 52 + 3 },
  // The largest time a session takes, reached and not.
  { startMs: Number.MAX_SAFE_INTEGER - 10, durationMs: 10, endMs: Number.MAX_SAFE_INTEGER },
  { startMs: Number.MAX_SAFE_INTEGER - 10, durationMs: 11, endMs: null },
];

test("the end a host is offered of a sound ends it, and the whole millisecond before it does not", async () => {
  const build = await built('playAudio "a.mp3"\nexit', "release");
  for (const { startMs, durationMs, samples = [], endMs } of ENDS) {
    const session = createFreshGeneratedSession(build, FRESH);
    session.run();
    session.observeTime(startMs);
    const { mediaId } = session.mediaPlaybackProjection()[0]!;
    session.reportMediaLoad(mediaId, { kind: "loaded", durationMs });
    const { segment } = session.mediaPlaybackProjection()[0]!;
    for (const [atMs, progressMs] of samples)
      session.observeTime(atMs, progressMs === null ? [] : [{ mediaId, segment, progressMs }]);
    const what = `${durationMs} ms from ${startMs}`;
    let offered: number | null | undefined;
    playOn(session, ({ sounds }) => {
      offered = sounds[0]?.endsAtMs;
      return null;
    });
    assert.equal(offered, endMs, what);
    const last = endMs ?? Number.MAX_SAFE_INTEGER;
    const tried: (readonly [number, string])[] = endMs === null ? [] : [[endMs, "halted"]];
    const beforeMs = endMs === null ? last : last - 1;
    if (beforeMs >= session.view().observedSessionTimeMs) tried.push([beforeMs, "waiting"]);
    for (const [nowMs, status] of tried) {
      const fork = session.fork();
      let asked = 0;
      playOn(fork, () => ((asked += 1) === 1 ? { kind: "observe", nowMs } : null));
      assert.equal(fork.standing().status, status, `${what} at ${nowMs}`);
    }
  }
});

test("a storage write waits for the host's answer, whatever time passes inside the call", async () => {
  const build = await built('save 5 as "kept"\nwait 1 s\nexit', "release");
  const session = createFreshGeneratedSession(build, FRESH);
  const stops: unknown[] = [];
  playOn(session, ({ foregroundAction }) => {
    stops.push(foregroundAction?.kind);
    if (stops.length === 1) return { kind: "observe", nowMs: 60_000 };
    return stops.length === 2 ? answer(foregroundAction!, { kind: "stored" }) : null;
  });
  assert.deepEqual(stops, ["storageWrite", "storageWrite", "delay"]);
  assert.deepEqual(session.inspectState().state.scriptStorage, [{ key: "kept", value: 5 }]);
});

test("an answer that hands in a photo needs the host's admission, as completeAction's does", async () => {
  const build = await built("let photo = takePhoto()\nsay photo, instant\nexit", "release");
  const holds = (reference: string): boolean => reference === "photo:1";
  for (const [options, refusal] of [
    [{}, "invalidPayload"],
    [{ capturedMedia: { holds } }, undefined],
  ] as const) {
    const session = createFreshGeneratedSession(build, FRESH);
    let asked = 0;
    const given = playOn(
      session,
      ({ foregroundAction }) => {
        asked += 1;
        return asked === 1
          ? answer(foregroundAction!, {
              kind: "captured",
              media: { kind: "image", reference: "photo:1" },
            })
          : null;
      },
      options,
    );
    assert.equal(given.refusal?.kind, refusal);
  }
});

test("a host that throws ends the session with its error", async () => {
  const session = createFreshGeneratedSession(await built(WAITS, "release"), FRESH);
  const spent = new Error("spent");
  assert.throws(
    () =>
      playOn(session, () => {
        throw spent;
      }),
    (error) => error === spent,
  );
  assert.throws(
    () => session.run(),
    (error) => error instanceof RuntimeSessionError && error.cause === spent,
  );
});

const never: Host = () => assert.fail("the host was asked");
const RANGED = `timer(duration: (1..3) s, async: true, repeat: true, display: "hidden") {}
wait 20 s
exit`;

test("playOn refuses a debug build's session and a random control with mayPause by name, changing nothing", async () => {
  const stepped = createFreshGeneratedSession(await built(RANGED, "debug"), FRESH);
  stepped.step();
  stepped.run();
  assert.notEqual(stepped.statementStop(), null);
  const pausing = createFreshGeneratedSession(await built(RANGED, "release"), FRESH, undefined, {
    randomControl: { mayPause: true },
  });
  for (const [session, message] of [
    [stepped, /debug build/u],
    [pausing, /mayPause/u],
  ] as const) {
    const before = session.exportSave();
    assert.throws(() => playOn(session, never), { name: "TypeError", message });
    assert.equal(session.exportSave(), before);
  }
});

test("a host reaches no session through playOn's options, nor its state through the class", async () => {
  const session = createFreshGeneratedSession(await built(WAITS, "release"), FRESH);
  session.run();
  const before = session.exportSave();
  const options = {
    get capturedMedia() {
      session.observeTime(1_000);
      return { holds: () => true };
    },
  };
  assert.throws(() => playOn(session, never, options), RuntimeSessionError);
  let kept: unknown;
  assert.throws(() =>
    GeneratedRuntimeSession.playInside(
      // @ts-expect-error -- the token is the module's own, so the call does not type-check either
      Symbol("playOn"),
      session,
      () => undefined,
      (inside) => {
        kept = inside;
        return { events: [] };
      },
    ),
  );
  assert.equal(kept, undefined);
  assert.equal(session.exportSave(), before);
});

test("a session paused at a draw asks no host and says why", async () => {
  const debug = createFreshGeneratedSession(await built(RANGED, "debug"), FRESH);
  debug.runOn();
  debug.observeTime(20_000, [], { randomControl: { mayPause: true } });
  const session = debug.forkInto(await built(RANGED, "release"));
  const drawId = session.standing().pendingDraw;
  assert.notEqual(drawId, null);
  const before = session.exportSave();
  assert.deepEqual(playOn(session, never).refusal, { kind: "randomDrawPending", drawId });
  assert.equal(session.exportSave(), before);
});
