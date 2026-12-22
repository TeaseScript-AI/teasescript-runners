import assert from "node:assert/strict";
import { expectedTest, fieldOf, playFixture } from "../../helpers/expected-play/expected-play.js";
import type { PlayStep } from "../../helpers/expected-play/trace.js";
// Image requests (#3016) in a session of generated code, over the fixture `ask-image-answers` in
// `tests/helpers/generated-waiting/`: answered with an image the host holds, kept as a stored file, or skipped, saved,
// restored and forked at their stops, as the play's row states it.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };
const NAME = "ask-image-answers";

/** An answer with `payload` to the interaction the play waits on, the host's references admitted. */
function answer(payload: Readonly<Record<string, unknown>>): PlayStep {
  return (before) => {
    const action = fieldOf(before.at(-1)?.state, "foregroundAction");
    assert.equal(fieldOf(action, "kind"), "interaction");
    return {
      kind: "completeAction",
      request: {
        actionId: fieldOf(action, "actionId"),
        actionKind: "interaction",
        interactionKind: fieldOf(action, "interactionKind"),
        payload,
      },
    };
  };
}

test("an image answer the host holds is kept among the sorted stored files, a skip or a reference it does not hold is refused", async () => {
  const run: PlayStep = { kind: "run" };
  const played = await playFixture(NAME, {
    fresh: FRESH,
    operations: [
      run,
      // A reference the host does not hold, and a skip of a request that allows none, are refused.
      answer({ kind: "image", reference: "elsewhere-1" }),
      answer({ kind: "skip" }),
      answer({ kind: "image", reference: "test-zebra" }),
      run,
      answer({ kind: "skip" }),
      run,
      answer({ kind: "image", reference: "test-apple" }),
      run,
    ],
    continued: true,
  });
  assert.deepEqual(
    played.operations.map(({ outcome }) => fieldOf(outcome, "kind") ?? null),
    [
      null,
      "invalidPayload",
      "invalidPayload",
      "completed",
      null,
      "completed",
      null,
      "completed",
      null,
    ],
  );
  assert.deepEqual(fieldOf(played.operations.at(-1)?.state, "storedFiles"), [
    "test-apple",
    "test-zebra",
  ]);
});
