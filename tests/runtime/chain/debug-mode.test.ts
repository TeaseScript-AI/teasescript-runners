import assert from "node:assert/strict";
import test from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { loadBuild, type ProgramFunction } from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";

// Debug's switch on a session of generated code takes the rules of `src/runtime/operations/debug-mode.ts`: a
// boolean while the session has not ended, the same value too; no code runs, no event is made, and nothing else changes.

/** A fresh session of generated code of `source`. */
async function session(source: string) {
  const plan = compileValidPlan(source);
  const { module, table } = generateJavaScript(plan);
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: the module's one export is `program(rt)` (`PROGRAM_HEAD`), which gives the program's parts.
  const program = imported.default as ProgramFunction<GeneratedLibrary>;
  return createFreshGeneratedSession(loadBuild(plan, table, program), { seed: 7 });
}

test("the switch on a session of generated code: a boolean sets the flag, the same value too, with no event and no other change to the save", async () => {
  const played = await session("wait 1 s\nexit");
  played.run();
  const save = played.exportSave();
  assert.deepEqual(played.setDebugMode(false), {
    events: [],
    outcome: { kind: "set", enabled: false },
  });
  assert.equal(played.exportSave(), save);
  assert.deepEqual(played.setDebugMode(true), {
    events: [],
    outcome: { kind: "set", enabled: true },
  });
  assert.equal(played.view().debugMode, true);
  const parsed = (text: string) =>
    // EVIDENCE: fixture: a generated save's JSON, its state the session's fields (`save.ts`).
    JSON.parse(text) as { state: Record<string, unknown> };
  assert.deepEqual(parsed(played.exportSave()).state, { ...parsed(save).state, debugMode: true });
});

test("the switch on a session of generated code refuses a value but a boolean, and takes none once the session halted or failed", async () => {
  const waiting = await session("wait 1 s\nexit");
  waiting.run();
  const save = waiting.exportSave();
  assert.deepEqual(waiting.setDebugMode("yes").outcome, {
    kind: "invalidRequest",
    message: "debugMode must be set to a boolean.",
  });
  assert.equal(waiting.exportSave(), save);
  waiting.observeTime(1000);
  waiting.run();
  assert.equal(waiting.view().status, "halted");
  assert.deepEqual(waiting.setDebugMode(true).outcome, { kind: "invalidState", status: "halted" });
  const failed = await session("let xs = [1]\nsay xs[5], instant\nexit");
  failed.run();
  assert.equal(failed.view().status, "failed");
  assert.deepEqual(failed.setDebugMode(true).outcome, { kind: "invalidState", status: "failed" });
  assert.equal(failed.view().debugMode, false);
});
