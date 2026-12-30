import assert from "node:assert/strict";
import baseTest from "node:test";

import { observePlayerRuntimeTime } from "../../player/runtime/runtime-adapter.js";
import {
  playerRuntimeAwaitsMedia,
  playerRuntimeInteractionActionIds,
  playerRuntimeTimers,
  playerShownInteraction,
} from "../../player/runtime/runtime-view.js";
import { skipping } from "../helpers/core-refusals.js";
import { generatedStart } from "../helpers/player/generated-builds.js";

const test = skipping(baseTest, import.meta.url);

/** The Playroom's view of `source` with a basic block started at 1 s and one of the higher level at 3 s. */
async function twoBlocks(source: string) {
  let { session } = await generatedStart(source);
  const ids = [session.state.foregroundAction!.actionId];
  for (const nowMs of [1_000, 3_000]) {
    session = observePlayerRuntimeTime(session, nowMs).session;
    ids.push(session.state.foregroundAction!.actionId);
  }
  return { state: session.state, ids };
}

test("the questions under two blocks stay open for what the player typed in them", async () => {
  const { state, ids } = await twoBlocks(`timer async 1 s {
  let b = askText "basic?"
}
timer(duration: 3 s, async: true, priorityInterrupt: true) {
  let h = askText "higher?"
}
let m = askText "main?"
exit`);
  assert.deepEqual(playerRuntimeInteractionActionIds(state).toSorted(), ids);
});

test("the inner question under two blocks stays in view while each block before it only waits unseen", async () => {
  const sound = 'playAudio async "https://example.org/tick.mp3"';
  for (const [basic, shown] of [
    [sound, 0],
    ['let b = askText "basic?"', 1],
    ["wait 5 s", null],
  ] as const) {
    const { state, ids } = await twoBlocks(`timer async 1 s {
  ${basic}
}
timer(duration: 3 s, async: true, priorityInterrupt: true) {
  ${sound}
}
let m = askText "main?"
exit`);
    const expected = shown === null ? undefined : ids[shown];
    assert.equal(playerShownInteraction(state)?.actionId, expected, basic);
  }
});

test("the script still waits for the sound that two blocks interrupted", async () => {
  const { state } = await twoBlocks(`timer async 1 s {
  wait 5 s
}
timer(duration: 3 s, async: true, priorityInterrupt: true) {
  wait 5 s
}
playAudio "https://example.org/tick.mp3"
exit`);
  assert.equal(playerRuntimeAwaitsMedia(state, 1), true);
});

test("the countdowns under two blocks stay on screen, each standing where its block started", async () => {
  const { state } = await twoBlocks(`timer async 1 s {
  timer 10 s
}
timer(duration: 3 s, async: true, priorityInterrupt: true) {
  timer 30 s
}
timer 20 s
exit`);
  assert.deepEqual(
    playerRuntimeTimers(state, 4_000).map(({ remainingSeconds, deadlineMs }) => [
      remainingSeconds,
      deadlineMs,
    ]),
    [
      [19, null],
      [8, null],
      [29, 33_000],
    ],
  );
});
