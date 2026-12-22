// The run's answer ledger (#6368), the one writer of a run's answer counts: what an earlier run's request does once a
// run begins, and that a holder of a run cannot write its counts. A single run's replies, losses and refusals are the
// recovery rows' (`player-connection-loss-recovery.test.ts`).

import assert from "node:assert/strict";
import test from "node:test";
import { nextTick } from "vue";

import { BridgeLostError, BridgeRequestError } from "../../player/engine-bridge/client.js";
import {
  createAnswerLedger,
  type RunAnswers,
} from "../../player/vue/src/session/persistence/answerLedger.js";

/** A ledger and how often it renewed the shown run's save. */
function ledger() {
  const renewed = { count: 0 };
  return { answers: createAnswerLedger(() => (renewed.count += 1)), renewed };
}

/** A send held until the test settles it. */
function held<T>() {
  let settle!: { resolve: (value: T) => void; reject: (error: unknown) => void };
  const sent = new Promise<T>((resolve, reject) => (settle = { resolve, reject }));
  return { send: () => sent, ...settle };
}
type HeldReply = ReturnType<typeof held<{ kind: string }>>;

/** Settles `tracked`, and the tick after it in which an admitted answer renews the save. */
async function settled(tracked: Promise<unknown>) {
  await tracked.catch(() => undefined);
  await nextTick();
}

const counts = (run: RunAnswers) => ({ admitted: run.admitted, outstanding: run.outstanding });
const refused = () =>
  new BridgeRequestError({
    kind: "bridge",
    class: "BridgeRequestError",
    code: "basis",
    message: "Refused.",
    ended: false,
  });
const engineFailure = () =>
  new BridgeRequestError({
    kind: "engine",
    class: "TypeError",
    code: null,
    message: "The op threw.",
    ended: false,
  });

test("a run's counts change only in its ledger: its holder cannot write them", () => {
  const { answers } = ledger();
  const run = answers.run();
  Reflect.set(run, "outstanding", 1);
  assert.equal(answers.run().outstanding, 0);
  assert.equal(answers.run(), run, "one view per run");
});

test("an earlier run's late reply, loss, refusal or engine failure settles only that run, and renews no save", async () => {
  const outcomes = [
    [
      "admitted",
      (reply: HeldReply) => reply.resolve({ kind: "completed" }),
      { admitted: 1, outstanding: 0 },
    ],
    [
      "lost",
      (reply: HeldReply) => reply.reject(new BridgeLostError("Lost.")),
      { admitted: 0, outstanding: 1 },
    ],
    ["refused", (reply: HeldReply) => reply.reject(refused()), { admitted: 0, outstanding: 0 }],
    [
      "an engine's failure",
      (reply: HeldReply) => reply.reject(engineFailure()),
      { admitted: 0, outstanding: 1 },
    ],
  ] as const;
  for (const [name, settle, earlierAfter] of outcomes) {
    const { answers, renewed } = ledger();
    const earlier = answers.run();
    const reply = held<{ kind: string }>();
    const tracked = answers.track("selectChoice", "player", reply.send);
    answers.begin();
    const shown = answers.run();
    assert.notEqual(shown, earlier, name);
    settle(reply);
    await settled(tracked);
    assert.deepEqual(counts(shown), { admitted: 0, outstanding: 0 }, name);
    assert.deepEqual(counts(earlier), earlierAfter, name);
    assert.equal(renewed.count, 0, name);
  }
});

test("a run that begins after an answer is admitted, before its renewal's tick, gets no renewal", async () => {
  const { answers, renewed } = ledger();
  const earlier = answers.run();
  const reply = held<{ kind: string }>();
  const tracked = answers.track("submitForm", "player", reply.send);
  reply.resolve({ kind: "completed" });
  // Queued after the ledger's continuation, which counts the answer and asks for the tick.
  const atBegin = await new Promise((done) =>
    queueMicrotask(() => {
      done({ ...counts(earlier), renewals: renewed.count });
      answers.begin();
    }),
  );
  await settled(tracked);
  assert.deepEqual(atBegin, { admitted: 1, outstanding: 0, renewals: 0 });
  assert.equal(renewed.count, 0);
});
