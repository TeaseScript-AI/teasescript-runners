import assert from "node:assert/strict";
import test from "node:test";

import { OtherPlan } from "../../player/engine-bridge/build-data.js";
import { loadBuildSource } from "../../player/engine-bridge/build-source.js";
import { GeneratedBuildRefused } from "../../src/generated-route.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { buildOfPlan } from "../helpers/player/generated-builds.js";

// The engine's host loads a build as the form (#3027) and of the plan it asked for: whatever its table or its needs say
// against that refuses it before its module is imported, so that a release reply to the debug request, or a package
// whose files changed, runs nothing here.

const plan = compileValidPlan('say "a", instant\nexit');
const { needs, table: release } = buildOfPlan(plan);
const { table: debug } = buildOfPlan(plan, "debug");
const source = (table: string) => ({ needs, table, module: 'throw new Error("imported");' });
const changed = (table: string, field: string, value: unknown) =>
  JSON.stringify({ ...JSON.parse(table), [field]: value });

test("the engine's host refuses a build before it imports the module: of the other form, without event rows, of another plan, of an older version, or without needs", async () => {
  await assert.rejects(loadBuildSource(source(debug)), {
    name: "TypeError",
    message: /is a release build: its table has no debug marks/,
  });
  await assert.rejects(loadBuildSource(source(release), "debug"), {
    name: "TypeError",
    message: /loaded as the debug form is a debug build: its table has debug marks/,
  });
  const { events: _, ...rows } = JSON.parse(debug).debug;
  await assert.rejects(loadBuildSource(source(changed(debug, "debug", rows)), "debug"), {
    name: "TypeError",
    message: /debug\.events is missing/,
  });
  const other = `sha256:${"0".repeat(64)}`;
  await assert.rejects(loadBuildSource(source(release), "release", other), OtherPlan);
  await assert.rejects(loadBuildSource(source(debug), "debug", other), OtherPlan);
  // An older build brings no needs in today's form, and it is refused as an older one.
  const older = { ...source(changed(release, "version", 1)), needs: null };
  await assert.rejects(loadBuildSource(older), GeneratedBuildRefused);
  await assert.rejects(loadBuildSource({ ...source(release), needs: null }), {
    name: "TypeError",
    message: "The server's generated build is malformed.",
  });
});
