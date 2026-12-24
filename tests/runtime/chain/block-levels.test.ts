import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { skipping } from "../../helpers/core-refusals.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { withLevels } from "../../helpers/runtime/block-levels.js";
import { type ContinuedOptions, playContinued } from "../../helpers/runtime/emitted-play.js";

const test = skipping(baseTest, import.meta.url);

// Blocks of two levels (#8508), each play also restored and forked at every stop (`playContinued`).

/** What `source` says and warns of, in order. */
async function lines(source: string, options: ContinuedOptions = {}): Promise<string[]> {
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

test("of the blocks queued at one point the higher level's goes first, the others in their order, with Step as without", async () => {
  assert.deepEqual(await lines(SAME_POINT, { mediaDurationMs: 4_000 }), ["H", "B1", "B2", "C"]);
  const session = createFreshGeneratedSession(await levelled(SAME_POINT, "debug"), FRESH);
  const events: GeneratedEvent[] = [];
  let stops = 0;
  const steps = (result: { readonly events: readonly GeneratedEvent[] }): void => {
    events.push(...result.events, ...session.run().events);
    for (; session.statementStop() !== null; stops += 1) events.push(...session.step().events);
  };
  session.step();
  steps({ events: [] });
  steps(session.reportMediaLoad(1, { kind: "loaded", durationMs: 4_000 }));
  steps(session.observeTime(1_000, [{ mediaId: 1, segment: 1, progressMs: 1_000 }]));
  assert.deepEqual(told(events), ["H", "B1", "B2", "C"]);
  assert.ok(stops >= 7, "a stop before each statement");
});

test("a block of the higher level due at the same moment as a basic one goes first, whatever starts either", async () => {
  const basic = 'say "B1", instant\n  say "B2", instant';
  for (const [first, second] of [
    [`timer async 2 s {\n  ${basic}\n}`, 'timer async 2 s { say "H", instant } // higher'],
    [
      `timer async 2 s {\n  ${basic}\n}`,
      'playAudio async "a.mp3" {\n  finish { say "H", instant } // higher\n}',
    ],
    [
      `timer async 2 s {\n  ${basic}\n}`,
      'playAudio async "a.mp3" {\n  at 2 s { say "H", instant } // higher\n}',
    ],
    [
      `playAudio async "a.mp3" {\n  at 2 s {\n  ${basic}\n  }\n}`,
      'timer async 2 s { say "H", instant } // higher',
    ],
  ])
    assert.deepEqual(
      await lines(`${first}\n${second}\nwait 5 s\nexit`, { mediaDurationMs: 2_000 }),
      ["H", "B1", "B2"],
      second,
    );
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
  const build = await levelled(QUESTIONS, "release");
  const fresh = createFreshGeneratedSession(build, FRESH);
  fresh.run();
  const asked = [fresh.view().foregroundAction!.actionId];
  for (const buttonId of [1, 2]) {
    assert.equal(fresh.pressPermanentButton(buttonId).outcome.kind, "pressed");
    fresh.run();
    asked.push(fresh.view().foregroundAction!.actionId);
  }
  const about = (actionId: number) => ({
    actionId,
    actionKind: "interaction",
    interactionKind: "text",
  });
  const answered = (session: GeneratedRuntimeSession, actionId: number, text: string) =>
    session.completeAction({
      ...about(actionId),
      payload: { kind: "submittedText", submittedText: text },
    });
  for (const session of [fresh.fork(), restoreGeneratedSession(build, fresh.exportSave())]) {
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
      assert.deepEqual(answered(session, actionId, "early").outcome, suspended);
      const update = { kind: "draft", text: "early" };
      assert.deepEqual(
        session.updateInteraction({ ...about(actionId), update }).outcome,
        suspended,
      );
    }
    assert.equal(session.exportSave(), save);
    const events = ["three", "two", "one"].flatMap((text, index) => {
      const done = answered(session, asked.at(-1 - index)!, text);
      assert.equal(done.outcome.kind, "completed");
      return [...done.events, ...session.run().events];
    });
    assert.deepEqual(told(events), ["h three", "b two", "m one"]);
  }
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
});

test("at a Debug stop in a basic block, a sound's load whose higher cue would start there waits", async () => {
  const source = `timer async 1 s {
  playAudio async "a.mp3" {
    at 0 s { say "H", instant } // higher
  }
  say "B1", instant
  say "B2", instant
}
wait 9 s
exit`;
  const session = createFreshGeneratedSession(await levelled(source, "debug"), FRESH);
  session.run();
  session.step();
  const events = [...session.observeTime(1_000).events, ...session.run().events];
  const load = () => session.reportMediaLoad(1, { kind: "loaded", durationMs: 4_000 });
  while (session.statementStop() !== null && !told(events).includes("B1"))
    events.push(...session.step().events);
  assert.notEqual(session.statementStop(), null);
  assert.deepEqual(load().outcome, { kind: "executionPending", mediaId: 1 });
  events.push(...session.runOn().events);
  events.push(...load().events, ...session.run().events);
  assert.deepEqual(told(events), ["B1", "B2", "H"]);
});
