import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { GeneratedBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import {
  DEFAULT_MAX_CALL_DEPTH,
  MAX_SUPPORTED_CALL_DEPTH,
} from "../../../src/runtime/snapshot/state.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Saves of calls on generated code: the call depth a save keeps, a stack as deep as the default depth, and a caller's
// held result.

/** No reading times. */
const FRESH = { seed: 0x1234_5678, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };

async function generated(source: string): Promise<GeneratedBuild<GeneratedLibrary>> {
  const plan = compileValidPlan(source);
  return loadPlay(plan, generateJavaScript(plan));
}

test("a save keeps the supported call-depth ceiling it was made with", async () => {
  const build = await generated("exit");
  const session = createFreshGeneratedSession(build, { maxCallDepth: MAX_SUPPORTED_CALL_DEPTH });
  session.run();
  const restored = restoreGeneratedSession(build, session.exportSave());
  assert.equal(restored.inspectState().state.maxCallDepth, MAX_SUPPORTED_CALL_DEPTH);
});

test("a call stack as deep as the default call depth saves, restores, and resumes", async () => {
  // Each caller waits inside its loop, in the argument of a changing call, so every frame keeps a loop and a prepared
  // reference.
  const build = await generated(
    [
      "function level(n) {",
      "  let items = [n]",
      "  repeat 1 {",
      "    if n <= 1 {",
      "      wait 1 s",
      "      return 1",
      "    }",
      "    items.add(level(n - 1))",
      "  }",
      "  return items.length",
      "}",
      `say level(${DEFAULT_MAX_CALL_DEPTH})`,
      "exit",
    ].join("\n"),
  );
  const session = createFreshGeneratedSession(build, FRESH);
  session.run();
  assert.equal(session.callStack().length, DEFAULT_MAX_CALL_DEPTH);
  // As the Playroom keeps a session and opens it again.
  const kept = session.exportSave();
  const restored = restoreGeneratedSession(build, kept);
  assert.equal(restored.exportSave(), kept);
  assert.equal(restored.observeTime(1_000).outcome.kind, "observed");
  const said = restored.run().events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  assert.deepEqual(said, ["2"]);
  assert.equal(restored.view().status, "halted");
});
