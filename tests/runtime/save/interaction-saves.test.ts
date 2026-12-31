import assert from "node:assert/strict";
import test from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { GeneratedBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";

// Saves of interactions on generated code: the pending action, its retained settlement and the answer's handoff, each
// save read back.

const FRESH = { seed: 7, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };
type Build = GeneratedBuild<GeneratedLibrary>;

async function generated(source: string, globals: readonly string[] = []): Promise<Build> {
  const plan = compileValidPlan(source, { globals });
  return loadPlay(plan, generateJavaScript(plan));
}

function fresh(build: Build, options: Partial<FreshRuntimeOptions> = {}): GeneratedRuntimeSession {
  return createFreshGeneratedSession(build, { ...FRESH, ...options });
}

const selected = (optionIndex: number) => ({ kind: "selectedOption", optionIndex });
const submitted = (submittedText: string) => ({ kind: "submittedText", submittedText });
test("a 0 choice answers 0, live and after a restore", async () => {
  // A choice whose option is 0 answers 0, not -0, by its index or by its text, also replayed after a restore.
  const zero = await generated('let result = askChoice 0: ["Zero"]\nexit');
  for (const payload of [selected(0), submitted("Zero")]) {
    const label = JSON.stringify(payload);
    const session = fresh(zero);
    session.run();
    const request = {
      actionId: session.view().foregroundAction!.actionId,
      actionKind: "interaction",
      interactionKind: "choice",
      payload,
    };
    const live = session.completeAction(request).outcome;
    const restored = restoreGeneratedSession(zero, session.exportSave());
    for (const outcome of [live, restored.completeAction(request).outcome]) {
      assert.ok(outcome.kind === "completed" || outcome.kind === "alreadySettled", label);
      assert.ok("result" in outcome.settlement, label);
      assert.ok(Object.is(outcome.settlement.result, 0), label);
    }
    restored.run();
    assert.equal(restored.inspectState().state.status, "halted", label);
  }
});
