import assert from "node:assert/strict";
import test from "node:test";

import type { PlayerBuild } from "../../player/engine-bridge/build-data.js";
import { heldBuild } from "../../player/runtime/generated-runner.js";
import {
  beginPlayerRuntimeCatchUp,
  observePlayerRuntimeTime,
  type PlayerRuntimeSession,
  restoreGeneratedPlayerSession,
  stepPlayerRuntimeTime,
} from "../../player/runtime/runtime-adapter.js";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { loadBuild, type ProgramFunction } from "../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../src/runtime/chain/session.js";
import { SessionStops } from "../../src/runtime/chain/stepping.js";
import type { GeneratedLibrary } from "../../src/runtime/entries/library.js";

// The Playroom adapter's time at a statement stop of generated code (#3027): a debug build's session gets no catch-up
// copy, so a late observation reaches it whole; a time jump at a stop is refused before the engine is called. No
// Worker request steps yet, so the debug build here asks for a stop at every mark from its construction on.

const SOURCE = 'wait 1 s\nwait 1 s\nsay "after", instant\nwait 10 s\nexit';
const NEEDS = { stageImages: [], locks: false, encrypts: false, camera: false };

async function builds(): Promise<{ readonly release: PlayerBuild; readonly debug: PlayerBuild }> {
  const plan = compileProject([{ path: "main.tease", source: SOURCE }]).plan!;
  const load = async (debug: boolean) => {
    const { module, table } = generateJavaScript(plan, debug ? { form: "debug" } : {});
    const imported: unknown = await import(
      `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
    );
    assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
    // EVIDENCE: the generator writes `program(rt)`, or in the debug form `program(rt, d)`, as the default export.
    const program = imported.default as ProgramFunction<GeneratedLibrary>;
    return loadBuild<GeneratedLibrary>(table, (rt, d) => {
      if (d instanceof SessionStops) d.intent = "step";
      return program(rt, d);
    });
  };
  return { release: await load(false), debug: await load(true) };
}

const published = (build: PlayerBuild, save: string) =>
  restoreGeneratedPlayerSession(heldBuild(build, NEEDS).restore(save), []);

const saveOf = (session: PlayerRuntimeSession) => session.engine.exportSave(session);

test("a debug build's session starts no catch-up copy: a late observation reaches it whole and stops at the first statement", async () => {
  const { release, debug } = await builds();
  const waiting = createFreshGeneratedSession(release, { seed: 7, globals: {} });
  waiting.run();
  const start = waiting.exportSave();
  assert.notEqual(beginPlayerRuntimeCatchUp(published(release, start), 3000), null);
  const session = published(debug, start);
  assert.equal(beginPlayerRuntimeCatchUp(session, 3000), null);
  // The first wait ends at 1000 ms and the stop before the next statement holds the rest observed.
  const observed = observePlayerRuntimeTime(session, 3000).session;
  assert.deepEqual(
    [observed.state.currentSessionTimeMs, observed.state.observedSessionTimeMs],
    [1000, 3000],
  );
  const replayed = restoreGeneratedSession(debug, start);
  replayed.observeTime(3000);
  replayed.run();
  assert.notEqual(replayed.statementStop(), null);
  assert.equal(saveOf(observed), replayed.exportSave());
});

test("a time jump at a stop returns the same publication, still current, its save unchanged", async () => {
  const { release, debug } = await builds();
  const waiting = createFreshGeneratedSession(release, { seed: 7, globals: {} });
  waiting.run();
  // At the stop the first wait's end led to, with nothing observed past it.
  const stopped = observePlayerRuntimeTime(published(debug, waiting.exportSave()), 1000).session;
  const save = saveOf(stopped);
  assert.equal(stepPlayerRuntimeTime(stopped, 5000), stopped);
  assert.ok(stopped.engine.accepts(stopped.revision));
  assert.equal(saveOf(stopped), save);
});
