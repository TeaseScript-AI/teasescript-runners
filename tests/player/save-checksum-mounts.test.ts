import assert from "node:assert/strict";
import test from "node:test";

import { buildAuthority } from "../../player/persistence/player-data/build-authority.js";
import { restoreRefusal } from "../../player/persistence/session-transfer-read.js";
import { CheckpointError } from "../../src/runtime/snapshot/checkpoint-json.js";
import { generatedTransferCases } from "../helpers/player/generated-transfer-cases.js";

// A save as the parent's page takes it (ADR 0028 point 5): one with one byte changed is refused whole and reads as
// damaged.

const DAMAGED =
  "This session is damaged, so it can't continue. Export it again in the browser where it was played.";

test("a save with one byte changed is refused whole on the parent's page, and the player reads it as damaged", async () => {
  const { planText, tableText, kept } = await generatedTransferCases();
  const authority = buildAuthority(planText, tableText, async () => null);
  const changed = kept.replace('"currentSessionTimeMs":0', '"currentSessionTimeMs":1');
  assert.notEqual(changed, kept);
  assert.ok(!("refusal" in (await authority.admitSave(kept))));
  for (const refused of [await authority.admitSave(changed), authority.openKeep(changed)]) {
    assert.ok("refusal" in refused && refused.refusal === "malformed");
    assert.ok(refused.error instanceof CheckpointError && refused.error.info.code === "TSK007");
    assert.equal(restoreRefusal(refused.error, changed).message, DAMAGED);
  }
});
