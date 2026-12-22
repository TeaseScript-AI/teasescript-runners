import assert from "node:assert/strict";
import test from "node:test";

import { loadBuildSource } from "../../player/engine-bridge/build-source.js";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";

// The engine's host loads a build as the form it asked for (#3027): a table not of that form is refused before its
// module is imported, so that a release reply to the debug request, or a written package build's debug table, never
// plays as the other form.

const plan = compileProject([{ path: "main.tease", source: 'say "a", instant\nexit' }]).plan!;
const NOT_IMPORTED = 'throw new Error("imported");';

test("the engine's host refuses a table of the other form before it imports the module, both ways", async () => {
  const debug = generateJavaScript(plan, { form: "debug" });
  const release = generateJavaScript(plan);
  await assert.rejects(loadBuildSource(plan, JSON.stringify(debug.table), NOT_IMPORTED), {
    name: "TypeError",
    message: /is a release build: its table has no debug marks/,
  });
  await assert.rejects(
    loadBuildSource(plan, JSON.stringify(release.table), NOT_IMPORTED, "debug"),
    {
      name: "TypeError",
      message: /loaded as the debug form is a debug build: its table has debug marks/,
    },
  );
});

test("the engine's host refuses a debug table without event rows, an older one, before it imports the module", async () => {
  const { table } = generateJavaScript(plan, { form: "debug" });
  const older = { ...table, debug: { marks: table.debug!.marks } };
  await assert.rejects(loadBuildSource(plan, JSON.stringify(older), NOT_IMPORTED, "debug"), {
    name: "TypeError",
    message: /debug must be \{ marks, events \}/,
  });
});
