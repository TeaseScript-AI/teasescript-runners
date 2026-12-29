import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, type ProjectSourceFile } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { GeneratedBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Saves of projects on generated code: the globals a save holds and the startup it never stands in again.

/** No reading times. */
const FRESH = { seed: 0x1234_5678, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };

/** A save's plain data, as a test edits it. */
interface State {
  globals: { name: string; value: unknown }[];
  activations: { bindings: { name: string; value: unknown }[] }[];
  chain: { place: number }[];
  failure: { path: string };
}

type Build = GeneratedBuild<GeneratedLibrary>;

async function project(files: readonly ProjectSourceFile[]): Promise<Build> {
  const plan = compileProject(files).plan!;
  return loadPlay(plan, generateJavaScript(plan));
}

/** The save of `project`'s session after its first run, and after `nowMs` and the run after it when given. */
function saved(build: Build, nowMs?: number): string {
  const session = createFreshGeneratedSession(build, FRESH);
  session.run();
  if (nowMs !== undefined) {
    session.observeTime(nowMs);
    session.run();
  }
  return session.exportSave();
}

test("a save holds the globals set up so far", async () => {
  const story = await project([
    {
      path: "main.tease",
      source: "global a = 1\nspeaker vera { }\nglobal b = a + 1\nwait 1 s\nexit",
    },
  ]);
  const started = saved(story);
  // EVIDENCE: fixture: a generated save is plain JSON data whose state holds its globals.
  const names = (JSON.parse(started) as { state: State }).state.globals.map(({ name }) => name);
  assert.deepEqual(names, ["a", "vera", "b"]);
});

test("a timer block waiting after the startup is saved above the frame it interrupted", async () => {
  // The frame below a waiting timer block stands after the startup, which set up every global the block may read.
  const story = await project([
    {
      path: "main.tease",
      source: "global g = 1\nglobal h = 2\ntimer async 1 s { wait 2 s }\nwait 2 s\nexit",
    },
  ]);
  const block = saved(story, 1000);
  assert.equal(restoreGeneratedSession(story, block).exportSave(), block);
});
