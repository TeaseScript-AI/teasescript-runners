import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { GeneratedRuntimeSession } from "../../../src/runtime/chain/session.js";
import {
  runtimeTimedWork,
  type RuntimeTimedWork,
} from "../../../src/runtime/operations/timed-work.js";
import { FRESH, opened } from "./timer-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("wait lowers to a foreground delay and settles only after an explicit observation", async () => {
  const { session } = await opened('wait 1.5 s\nsay "done"\nexit', FRESH);
  const waiting = session.run();
  assert.equal(session.view().status, "waiting");
  const delay = session.view().foregroundAction;
  assert.ok(delay?.kind === "delay");
  assert.equal(delay.deadlineMs, 1500);
  assert.deepEqual(
    waiting.events.map((event) => event.kind),
    ["actionRequested"],
  );

  const early = session.observeTime(1499, []);
  assert.equal(early.outcome.kind, "observed");
  assert.equal(session.view().status, "waiting");
  assert.equal(early.events.length, 0);

  const due = session.observeTime(1500, []);
  assert.equal(session.view().status, "running");
  assert.deepEqual(
    due.events.map((event) => event.kind),
    ["actionCompleted"],
  );
  const done = session.run();
  assert.equal(session.view().status, "halted");
  assert.deepEqual(
    done.events.map((event) => event.kind),
    ["say", "exit"],
  );
});

test("negative static waits fail compilation and backward observations never move session time backward", async () => {
  // ADR 0016: a statically provable negative duration is a compile-time error at the duration, whether it is a
  // negated literal or folded from arithmetic.
  for (const [source, end] of [
    ["wait -1 s", 9],
    ["wait (1 - 2) s", 12],
    ["wait 1 s - 2 s", 14],
  ] as const) {
    assert.deepEqual(
      compileSource(source).diagnostics.map((diagnostic) => [
        diagnostic.code,
        diagnostic.span.start.offset,
        diagnostic.span.end.offset,
      ]),
      [["TSV011", 5, end]],
      source,
    );
  }
  const { session } = await opened("wait 1 ms\nexit", { initialSessionTimeMs: 10 });
  session.run();
  assert.deepEqual(session.observeTime(2, []).outcome, {
    kind: "observed",
    currentSessionTimeMs: 10,
  });
  assert.equal(session.inspectState().state.currentSessionTimeMs, 10);
});

test("typed completion is idempotent and classifies time-driven, stale, and unknown IDs", async () => {
  const timed = (await opened("wait 10 ms\nexit", FRESH)).session;
  timed.run();
  const before = timed.exportSave();
  const delay = timed.completeAction({
    actionId: timed.view().foregroundAction!.actionId,
    actionKind: "delay",
    payload: { kind: "time", currentSessionTimeMs: 10 },
  });
  assert.equal(
    delay.outcome.kind,
    "invalidPayload",
    "time reaches a wait only through observation",
  );
  assert.deepEqual(delay.events, []);
  assert.equal(timed.exportSave(), before);

  const { session } = await opened('showButton "A"\nshowButton "B"\nexit', FRESH);
  session.run();
  const actionId = session.view().foregroundAction!.actionId;
  const press = (id: number) =>
    session.completeAction({
      actionId: id,
      actionKind: "interaction",
      interactionKind: "button",
      payload: { kind: "activate" },
    });
  assert.equal(press(actionId).outcome.kind, "completed");
  const duplicate = press(actionId);
  assert.equal(duplicate.outcome.kind, "alreadySettled");
  assert.deepEqual(duplicate.events, []);
  session.run();
  const secondId = session.view().foregroundAction!.actionId;
  assert.equal(press(secondId).outcome.kind, "completed");
  assert.equal(press(actionId).outcome.kind, "staleAction");
  assert.equal(press(secondId + 1).outcome.kind, "unknownAction");
});

test("runtimeTimedWork lists the work that comes due by time, which is where a host observes next", async () => {
  const immediate = { ...FRESH, seed: 5 };
  const due = (session: GeneratedRuntimeSession) =>
    runtimeTimedWork(session.view())
      .map(({ kind, deadlineMs, silent, drawsNextRound }) => ({
        kind,
        deadlineMs,
        silent,
        drawsNextRound,
      }))
      .sort((left, right) => left.deadlineMs - right.deadlineMs);
  const work = (kind: RuntimeTimedWork["kind"], deadlineMs: number, silent = false) => ({
    kind,
    deadlineMs,
    silent,
    drawsNextRound: false,
  });

  // A reading time and timer rounds: a round of a repeating timer without a block runs nothing, and a range draws
  // each next round.
  const timers = (
    await opened(
      [
        "let silent = timer(duration: 1 s, async: true, repeat: true)",
        "let ranged = timer(duration: (2..=3) s, async: true, repeat: true)",
        'let ticking = timer(duration: 1500 ms, async: true, repeat: true) {\n  say "tick", instant\n}',
        'say "Read this", 4 s',
        "exit",
      ].join("\n"),
      immediate,
    )
  ).session;
  timers.run();
  const listed = due(timers);
  assert.equal(listed.length, 4, JSON.stringify(listed));
  const [first, second, third, fourth] = listed;
  assert.deepEqual([first, second], [work("timer", 1_000, true), work("timer", 1_500)]);
  assert.deepEqual(fourth, work("chatPacingGate", 4_000));
  assert.ok(third?.kind === "timer" && third.silent && third.drawsNextRound, JSON.stringify(third));
  assert.ok(third.deadlineMs >= 2_000 && third.deadlineMs <= 3_000, JSON.stringify(third));

  // A presented button times out, but stands still while a block that waits interrupts it.
  const button = (
    await opened(
      'timer async 1 s {\n  wait 2 s\n}\nlet e = showButton "Go", timeout: 5 s\nexit',
      immediate,
    )
  ).session;
  button.run();
  assert.deepEqual(due(button), [work("timer", 1_000), work("interaction", 5_000)]);
  button.observeTime(1_000, []);
  button.run();
  assert.equal(button.view().interruptions[0]?.suspendedAction?.kind, "interaction");
  assert.deepEqual(due(button), [work("delay", 3_000)]);
  button.observeTime(3_000, []);
  button.run();
  assert.deepEqual(due(button), [work("interaction", 7_000)]);

  // A media event comes due once reported progress reached it. A queued cue block hides neither the foreground wait's
  // deadline nor the next cue the progress covers.
  const media = (
    await opened(
      [
        'playAudio async "beat.mp3" {',
        '  at 1 s {\n    say "one", instant\n  }',
        '  at 2 s {\n    say "two", instant\n  }',
        "}",
        "wait 10 s",
        "exit",
      ].join("\n"),
      immediate,
    )
  ).session;
  const playing = () => {
    const action = media.view().backgroundActions.find((candidate) => candidate.kind === "media");
    assert.ok(action?.kind === "media");
    return action.media;
  };
  media.run();
  assert.equal(media.view().foregroundAction?.kind, "mediaPlayback");
  assert.deepEqual(due(media), [], "the media waits for its load, which has no deadline");
  media.reportMediaLoad(playing().mediaId, { kind: "loaded", durationMs: 5_000 });
  media.run();
  assert.deepEqual(due(media), [work("delay", 10_000)], "no media event without progress");
  const { mediaId, segment } = playing();
  media.observeTime(2_500, [{ mediaId, segment, progressMs: 2_500 }]);
  assert.equal(media.view().queuedBlocks, 1);
  assert.deepEqual(due(media), [work("media", 2_000), work("delay", 10_000)]);
  media.run();
  assert.deepEqual(due(media), [work("delay", 10_000)]);

  // A failed session settles nothing further.
  const failed = (
    await opened(
      'timer async 1 s {\n  say "x", instant\n}\nlet parts = "x,abc".split(",")\nsay "${toInteger(parts[1])}"\nexit',
      immediate,
    )
  ).session;
  failed.run();
  assert.equal(failed.view().status, "failed");
  assert.equal(failed.view().backgroundActions.length, 1);
  assert.deepEqual(due(failed), []);
});
