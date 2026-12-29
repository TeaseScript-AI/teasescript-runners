import assert from "node:assert/strict";
import test from "node:test";

import { effectScope, ref, shallowRef } from "vue";
import { useQuestionTurn } from "../../player/vue/src/interaction/useQuestionTurn.js";
import { playerShownInteraction } from "../../player/runtime/runtime-view.js";
import {
  answerPlayerRuntimeCapture,
  answerPlayerRuntimeLock,
  observePlayerRuntimeTime,
  type PlayerLockAnswer,
  type PlayerRuntimeSession,
  reportPlayerRuntimeMediaLoad,
} from "../../player/runtime/runtime-adapter.js";
import { generatedStart } from "../helpers/player/generated-builds.js";

// The question that stays in view while a block only waits for something the player does not see, and how long an answer
// given meanwhile waits for it (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md, #8513), on real sessions.

/** A scene time to observe, or the host's answer to what the script waits for. */
type Step = number | "loaded" | "no photo" | "locked" | "submitted";

const LOCK_ANSWERS = {
  locked: { kind: "locked", text: "AAAA" },
  submitted: { kind: "submitted" },
} as const satisfies Record<string, PlayerLockAnswer>;

function take(session: PlayerRuntimeSession, step: Step): PlayerRuntimeSession {
  if (typeof step === "number") return observePlayerRuntimeTime(session, step).session;
  const waiting = session.state.foregroundAction;
  if (step === "loaded") {
    assert.equal(waiting?.kind, "mediaPlayback");
    const load = { kind: "loaded", durationMs: 200 } as const;
    return reportPlayerRuntimeMediaLoad(session, waiting.mediaId, load).session;
  }
  if (step === "no photo") {
    assert.equal(waiting?.kind, "capture");
    const none = { kind: "unavailable", reason: "denied" } as const;
    return answerPlayerRuntimeCapture(session, waiting.actionId, none).session;
  }
  assert.equal(waiting?.kind, "lock");
  return answerPlayerRuntimeLock(session, waiting.actionId, LOCK_ANSWERS[step]).session;
}

const sound = 'playAudio async "https://example.org/tick.mp3"\n';
const choice = 'let pick = askChoice "Obey", "Refuse"\n';
/** `block` interrupts `question` at 1 s. */
const interrupted = (block: string, question = choice) =>
  `timer async hidden 1 s {\n${block}\n}\n${question}`;

/** The shown session of `script`, publication by publication, and an answer that waits in it. */
async function page(script: string) {
  let { session } = await generatedStart(`${script}\nexit`);
  const lineage = {};
  let revision = 0;
  const publication = () => ({ ...session, lineage, revision: (revision += 1) });
  const shown = shallowRef(publication());
  const host = { epoch: 0, held: ref(false) };
  const scope = effectScope();
  const begin = scope.run(() =>
    useQuestionTurn({
      session: () => shown.value,
      epoch: () => host.epoch,
      held: () => host.held.value,
    }),
  )!;
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  const question = () => playerShownInteraction(shown.value.state)?.actionId;
  return {
    host,
    question,
    settled,
    stop: () => scope.stop(),
    async show(step: Step) {
      session = take(session, step);
      shown.value = publication();
      await settled();
    },
    /** An answer to the question in view: whether it can be given, once that is known. */
    answer() {
      const turn = begin(question()!, false);
      const waiting: { outcome: boolean | null; again: () => void } = {
        outcome: null,
        again() {
          waiting.outcome = null;
          void Promise.resolve(turn()).then((outcome) => (waiting.outcome = outcome));
        },
      };
      waiting.again();
      return waiting;
    },
  };
}

const ALONE = "publicKey: false, timeLock: false";

/**
 * What a block does, the steps from its start, the question in view at the start and after each step (`-` for none,
 * another letter for another question), and what becomes of an answer given after the first step.
 */
const blocks: readonly (readonly [string, string, readonly Step[], string, boolean])[] = [
  ["a photo is taken", interrupted("let shot = takePhoto()"), [1000, "no photo"], "aaa", true],
  [
    "a lock works, then asks the player and works, busy, with their password",
    interrupted(
      `let one = encryptText("a", password: "b", ${ALONE})\nlet two = encryptText("a", password: askPassword("Code"), ${ALONE})`,
    ),
    [1000, "locked", "submitted", "locked"],
    "aa--a",
    false,
  ],
  [
    "the picture goes",
    `showImage "https://example.org/still.png"\n${interrupted(`${sound}hideImage`)}`,
    [1000, "loaded"],
    "aaa",
    false,
  ],
  [
    "the block asks in the same words",
    interrupted(`${sound}let other = askChoice "Obey", "Refuse"`),
    [1000, "loaded"],
    "aab",
    false,
  ],
];

for (const [name, script, steps, view, taken] of blocks)
  test(`the question in view and an answer to it while a block runs: ${name}`, async () => {
    const { question, show, answer, stop } = await page(script);
    const seen = [question()];
    let given: ReturnType<typeof answer> | null = null;
    for (const step of steps) {
      await show(step);
      seen.push(question());
      given ??= answer();
    }
    const ids = [...new Set(seen)].filter((id) => id !== undefined);
    assert.equal(seen.map((id) => (id === undefined ? "-" : "ab"[ids.indexOf(id)])).join(""), view);
    assert.equal(given!.outcome, taken);
    stop();
  });

test("an answer waits for its question, and a refused one for a later publication", async () => {
  const { show, answer, settled, stop } = await page(interrupted(sound));
  await show(1000);
  const given = answer();
  await settled();
  assert.equal(given.outcome, null);
  await show("loaded");
  assert.equal(given.outcome, true);
  // The engine refused it in this publication, as where another block came first.
  given.again();
  await settled();
  assert.equal(given.outcome, null);
  await show(1500);
  assert.equal(given.outcome, true);
  stop();
});

test("a password leaves the view at each block, as it asks again empty", async () => {
  const { question, show, stop } = await page(
    interrupted(sound, 'let code = askPassword "Code?"\n'),
  );
  const asked = question();
  await show(1000);
  assert.equal(question(), undefined);
  await show("loaded");
  assert.equal(question(), asked);
  stop();
});

test("an answer ends with its session, or where Debug's rewind takes hold", async () => {
  for (const ends of ["epoch", "held", "unmount"] as const) {
    const { host, show, answer, settled, stop } = await page(interrupted(sound));
    await show(1000);
    const given = answer();
    if (ends === "epoch") host.epoch += 1;
    else if (ends === "held") host.held.value = true;
    else stop();
    await settled();
    await show("loaded");
    assert.equal(given.outcome, false, ends);
    stop();
  }
});
