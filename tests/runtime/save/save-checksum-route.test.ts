import assert from "node:assert/strict";
import test from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { loadBuild, type ProgramFunction } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { CheckpointError } from "../../../src/runtime/snapshot/checkpoint-json.js";

// A save read on a session's own path (ADR 0028 point 5): the runtime's own save restores as written, and a save with
// its contents changed is refused whole by its checksum before any of it is read.

async function built(files: Readonly<Record<string, string>>) {
  const result = compileProject(Object.entries(files).map(([path, source]) => ({ path, source })));
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  const { module, table } = generateJavaScript(result.plan!);
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: `PROGRAM_HEAD` writes `program(rt)` as the module's default export.
  return loadBuild(result.plan!, table, imported.default as ProgramFunction<GeneratedLibrary>);
}

test("a called file's activation that only its media holds restores byte for byte, and the media's block reads it (#3514)", async () => {
  const build = await built({
    "main.tease": 'call "room.tease"\nwait 10 s\nexit',
    "room.tease":
      'let n: integer = 7\nplayAudio async "tone.mp3" {\n  finish { say "${n}", instant }\n}\nend',
  });
  const session = createFreshGeneratedSession(build, { seed: 7 });
  session.run();
  const loading = session.view().backgroundActions.find((action) => action.kind === "media");
  assert.ok(loading?.kind === "media");
  session.reportMediaLoad(loading.media.mediaId, { kind: "loaded", durationMs: 100 });
  session.run();
  const saved = session.exportSave();
  const restored = restoreGeneratedSession(build, saved);
  assert.equal(restored.exportSave(), saved);
  const media = restored.view().backgroundActions.find((action) => action.kind === "media");
  assert.ok(media?.kind === "media");
  const progress = [
    { mediaId: media.media.mediaId, segment: media.media.segment, progressMs: 100 },
  ];
  const events = [...restored.observeTime(100, progress).events, ...restored.run().events];
  assert.deepEqual(
    events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["7"],
  );
});

test("a save whose typed value was changed is refused by its checksum at its first restore (#3514's re-save witness)", async () => {
  const build = await built({
    "main.tease": "let n = 6101\nwait 1 s\nlet out: integer = n\nwait 1 s\nexit",
  });
  const session = createFreshGeneratedSession(build, { seed: 7 });
  session.run();
  const saved = session.exportSave();
  assert.ok(saved.includes("6101"));
  assert.throws(
    () => restoreGeneratedSession(build, saved.replace("6101", '"text"')),
    (error: unknown) => error instanceof CheckpointError && error.info.code === "TSK007",
  );
});
