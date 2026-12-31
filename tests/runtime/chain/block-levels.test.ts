import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createFreshGeneratedSession,
  type GeneratedEvent,
} from "../../../src/runtime/chain/session.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { skipping } from "../../helpers/core-refusals.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { withLevels } from "../../helpers/runtime/block-levels.js";
import {
  type ContinuedOptions,
  playContinued,
  type Script,
} from "../../helpers/runtime/emitted-play.js";

const test = skipping(baseTest, import.meta.url);

// Blocks of two levels (#8508).

/** What `source` says and warns of, in order, played also restored and forked at every stop (`playContinued`). */
async function lines(source: Script, options: ContinuedOptions = {}): Promise<string[]> {
  const built = (plan: InstructionPlan) => withLevels(source, plan);
  return told((await playContinued(source, { ...options, built })).events);
}

const told = (events: readonly GeneratedEvent[]): string[] =>
  events.flatMap((event) =>
    event.kind === "say" ? [event.text] : event.kind === "developerWarning" ? [event.code] : [],
  );

const FRESH = { seed: 7, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };

function levelled(source: string, form: "release" | "debug") {
  const { plan, ...program } = withLevels(source, compileValidPlan(source), form);
  return loadPlay(plan, program);
}

test("a block of the higher level interrupts a basic one, and blocks of one level wait for each other", async () => {
  assert.deepEqual(
    await lines(`timer async 1 s {
  say "B"
  wait 5 s
  say "b"
}
timer async 2 s { say "peer" }
timer async 3 s { // higher
  say "H"
  wait 2 s
  say "h"
}
timer async 4 s { say "other" } // higher
wait 10 s
say "M"
exit`),
    ["B", "H", "h", "other", "b", "peer", "M"],
  );
});

const SAME_POINT = `function greet {
  say "B1", instant
  say "B2", instant
}
playAudio async "a.mp3" {
  at 1 s { greet() }
  at 1 s { say "C", instant }
  at 1 s { say "H", instant } // higher
}
wait 3 s
exit`;

test("of the blocks queued at one point the higher level's goes first, the others in their order", async () => {
  const session = createFreshGeneratedSession(await levelled(SAME_POINT, "debug"), FRESH);
  const events: GeneratedEvent[] = [];
  const depths: number[] = [];
  const steps = (result: { readonly events: readonly GeneratedEvent[] }): void => {
    events.push(...result.events, ...session.run().events);
    while (session.statementStop() !== null) {
      depths.push(session.view().interruptions.length);
      events.push(...session.step().events);
    }
  };
  session.step();
  steps({ events: [] });
  steps(session.reportMediaLoad(1, { kind: "loaded", durationMs: 4_000 }));
  steps(session.observeTime(1_000, [{ mediaId: 1, segment: 1, progressMs: 1_000 }]));
  assert.deepEqual(told(events), ["H", "B1", "B2", "C"]);
  assert.equal(Math.max(...depths), 1, "the higher block goes before the basic one, not over it");
});

/** Three questions, one on each path. */
const QUESTIONS = `showPermanentButton "Break" {
  let b = askText "basic?"
  say "b \${b}"
}
showPermanentButton "Bell" { // higher
  let h = askText "higher?"
  say "h \${h}"
}
let m = askText "main?"
say "m \${m}"
exit`;

test("the questions of both interrupted paths stand suspended, and are answered from the top down", async () => {
  const session = createFreshGeneratedSession(await levelled(QUESTIONS, "release"), FRESH);
  session.run();
  const asked = [session.view().foregroundAction!.actionId];
  for (const buttonId of [1, 2]) {
    assert.equal(session.pressPermanentButton(buttonId).outcome.kind, "pressed");
    session.run();
    asked.push(session.view().foregroundAction!.actionId);
  }
  const about = (actionId: number) => ({
    actionId,
    actionKind: "interaction",
    interactionKind: "text",
  });
  const answered = (actionId: number, text: string) =>
    session.completeAction({
      ...about(actionId),
      payload: { kind: "submittedText", submittedText: text },
    });
  const save = session.exportSave();
  assert.deepEqual(
    session.view().interruptions.map(({ suspendedAction }) => suspendedAction?.actionId),
    asked.slice(0, 2),
  );
  assert.deepEqual(
    session.permanentButtonProjection().map(({ busy }) => busy),
    [true, true],
  );
  for (const actionId of asked.slice(0, 2)) {
    const suspended = { kind: "suspendedAction", actionId };
    assert.deepEqual(answered(actionId, "early").outcome, suspended);
    const update = { kind: "draft", text: "early" };
    assert.deepEqual(session.updateInteraction({ ...about(actionId), update }).outcome, suspended);
  }
  assert.equal(session.exportSave(), save);
  const events = ["three", "two", "one"].flatMap((text, index) => {
    const done = answered(asked.at(-1 - index)!, text);
    assert.equal(done.outcome.kind, "completed");
    return [...done.events, ...session.run().events];
  });
  assert.deepEqual(told(events), ["h three", "b two", "m one"]);
});

test("the return of a block that asked breaks the flow, also after a higher block ran over it", async () => {
  const source = `timer async 1 s {
  showButton "Go", timeout: 1 s
  wait 3 s
}
timer async 3 s { // higher
  wait 1 s
}
wait 10 s
exit`;
  const session = createFreshGeneratedSession(await levelled(source, "release"), FRESH);
  session.run();
  const breaks = [1_000, 3_000, 4_000, 6_000].map((nowMs) => {
    session.observeTime(nowMs);
    session.run();
    return [session.view().interruptions.length, session.view().flowBreaks];
  });
  assert.deepEqual(breaks, [
    [1, 0],
    [2, 0],
    [1, 0],
    [0, 1],
  ]);
});

test("plays that both interrupted paths wait for end under the blocks, each path then going on once", async () => {
  assert.deepEqual(
    await lines(
      `timer async 1 s {
  say "B"
  playVideo "b.mp4"
  say "b"
}
timer async 2 s { // higher
  say "H"
  wait 5 s
  say "h"
}
playAudio "a.mp3"
say "M"
exit`,
      { mediaDurationMs: 4_000 },
    ),
    ["B", "H", "h", "b", "M"],
  );
});

test("TSW018 counts only what a timer's block takes itself, not the time a higher block ran over it", async () => {
  const beat = (blockSeconds: number, higher: string) => `let rounds = 0
let beat = timer(duration: 5 s, async: true, repeat: true) {
  rounds += 1
  say "B"
  wait ${blockSeconds} s
  if rounds == 2 { beat.stop() }
}
timer async 6 s { // higher
  say "H"
  ${higher}
}
wait 7 s
exit`;
  // The round that ends at 10 s ends in the block's own last second: it stood still for 3.5 s of that round.
  assert.deepEqual(await lines(beat(2, "wait 3500 ms")), ["B", "H", "B"]);
  // The round also ends under the higher block, which runs until 11 s.
  assert.deepEqual(await lines(beat(2, "wait 5 s")), ["B", "H", "B"]);
  assert.deepEqual(await lines(beat(6, "let n = 1")), ["B", "H", "TSW018", "B"]);
  // The same where the higher block leaves for another file, which then returns to the basic one.
  const source = `let beat = timer(duration: 5 s, async: true, repeat: true) {
  say "B"
  call "part.tease"
}
timer async 6 s { // higher
  say "H"
  wait 3 s
  goto "next.tease"
}
wait 5500 ms
beat.stop()
exit`;
  const files = [
    { path: "main.tease", source },
    { path: "part.tease", source: "wait 2 s\nend" },
    { path: "next.tease", source: 'say "next"\nwait 1500 ms\nend' },
  ];
  const warnings = ["TSV073", "TSV071"];
  assert.deepEqual(await lines(files, { warnings }), ["B", "H", "next", "B"]);
});

test("at a Debug stop in a basic block, a sound's failure that would start its higher finish block there waits", async () => {
  const source = `playAudio async "a.mp3" {
  finish { say "H", instant } // higher
}
timer async 1 s {
  say "B1", instant
  say "B2", instant
}
wait 9 s
exit`;
  const session = createFreshGeneratedSession(await levelled(source, "debug"), FRESH);
  session.run();
  session.reportMediaLoad(1, { kind: "loaded", durationMs: 500 });
  session.run();
  session.step();
  session.observeTime(1_000);
  const events = [...session.run().events, ...session.step().events];
  assert.notEqual(session.statementStop(), null, "the stop before B2");
  // Reported at the stop, the sound has ended by then: the failure settles that end first.
  session.observeTime(1_000, [{ mediaId: 1, segment: 1, progressMs: 1_000 }]);
  const pending = { kind: "executionPending", mediaId: 1 };
  assert.deepEqual(session.reportMediaLoad(1, { kind: "failed" }).outcome, pending);
  events.push(...session.runOn().events, ...session.observeTime(1_001).events);
  events.push(...session.run().events);
  assert.deepEqual(told(events), ["B1", "B2", "H"]);
});
