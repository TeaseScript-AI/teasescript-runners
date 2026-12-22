import assert from "node:assert/strict";
import test from "node:test";

import { CONVERSATION_ENTRANCE_MS } from "../../player/presentation/conversation-entrance.js";
import { cameIn } from "../../player/vue/src/interaction/useFreshPress.js";

// A press counts once the new controls have finished coming in (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md, #7703).
test("a press counts from the end of the controls' entrance, not just before it", () => {
  const presentedAt = 1000;
  assert.equal(cameIn(presentedAt + CONVERSATION_ENTRANCE_MS - 1, presentedAt), false);
  assert.equal(cameIn(presentedAt + CONVERSATION_ENTRANCE_MS, presentedAt), true);
});
