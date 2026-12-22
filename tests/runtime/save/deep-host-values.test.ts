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
import { withValidationTestStatistics } from "../../../src/validation-testing.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { deepList, deepSetChain, mixedNest } from "../../helpers/runtime-state-comparison.js";

// A host value 10,000 levels deep on generated code: admitted, copied into a variable, saved, restored and forked at a
// wait, and played to the end. Each check compares texts or counts, never the deep value itself, which a recursive
// comparison could not walk.

const DEPTH = 10_000;
const SOURCE = 'let copy = hostValue\nwait 1 ms\nsay "done", instant\nexit';

async function generated(): Promise<GeneratedBuild<GeneratedLibrary>> {
  const plan = compileValidPlan(SOURCE, { globals: ["hostValue"] });
  return loadPlay(plan, generateJavaScript(plan));
}

/**
 * What a session given `hostValue` says to the end, restored from its save and forked at the wait; `restoredWith`, when
 * given, reads the restored session's state first.
 */
function played(
  build: GeneratedBuild<GeneratedLibrary>,
  hostValue: SerializableRuntimeValue,
  restoredWith?: (state: ReturnType<GeneratedRuntimeSession["inspectState"]>) => void,
): readonly string[] {
  const session = createFreshGeneratedSession(build, { seed: 1, globals: { hostValue } });
  session.run();
  assert.equal(session.view().status, "waiting");
  const kept = session.exportSave();
  assert.equal(session.fork().exportSave(), kept, "a fork at the wait is the session");
  const restored = restoreGeneratedSession(build, kept);
  assert.equal(restored.exportSave(), kept, "the save reads back to itself");
  restoredWith?.(restored.inspectState());
  restored.observeTime(1);
  const said = restored.run().events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  assert.equal(restored.view().status, "halted");
  return said;
}

test("a 20,000-level host list is copied, saved, restored and forked at a wait, and plays to the end", async () => {
  // Twice the depth of the other cases: a recursive capture failed before 20,000 levels.
  const depth = 2 * DEPTH;
  const said = played(await generated(), deepList(depth, "leaf"), ({ globals }) => {
    // Walked level by level, so the check needs no recursion: every list holds one item, the leaf at the bottom.
    let value = globals.find(({ name }) => name === "hostValue")?.value;
    for (let level = 0; level < depth; level += 1) {
      assert.ok(typeof value === "object" && value?.kind === "list", `list level ${level}`);
      assert.equal(value.items.length, 1, `list level ${level}`);
      value = value.items[0];
    }
    assert.equal(value, "leaf");
  });
  assert.deepEqual(said, ["done"]);
});

test("a 10,000-level host value that nests sets is admitted by its sets' members, never by whole exact keys", async () => {
  // In CI lists, objects, dicts and sets in turn; on demand also a chain of two-member sets.
  const values: [string, SerializableRuntimeValue][] = [["nest", mixedNest(DEPTH)]];
  if (process.env.FUZZ_ACCEPTANCE === "1") values.push(["set chain", deepSetChain(DEPTH)]);
  const build = await generated();
  for (const [name, hostValue] of values) {
    const { said, counts } = withValidationTestStatistics((finish) => ({
      said: played(build, hostValue),
      counts: finish().counts,
    }));
    assert.deepEqual(said, ["done"], name);
    assert.ok((counts.setValidationPrints ?? 0) > 0, name);
    assert.equal(counts.setValidationExactKeys, undefined, name);
  }
});
