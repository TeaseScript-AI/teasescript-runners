import assert from "node:assert/strict";
import test from "node:test";

import { runRetentionChild } from "../../helpers/retention-witness.js";

/*
 * The say markup memo of generated code (`src/runtime/entries/say.ts`): a say's markup is kept by its session, by the
 * say's place, for as long as that session lives, and not by the build. Its reuse within a session is
 * `entries/generated-programs`' (a published event is a copy, so a session's events cannot show it).
 */

test("a say that interpolates a session's data keeps nothing of it once the session is gone, while its build lives", () => {
  const { report, hits } = runRetentionChild(
    new URL("../../helpers/say-memo-retention-child.js", import.meta.url),
    ["ended", "kept"],
  );
  assert.deepEqual(report, { builds: 2, kept: 1 });
  assert.deepEqual(hits.get("ended"), [], "the ended session's text is held");
  assert.ok(hits.get("kept")!.length > 0, "the kept result's text is found");
});
