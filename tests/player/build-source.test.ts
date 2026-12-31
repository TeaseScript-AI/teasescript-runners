import assert from "node:assert/strict";
import test from "node:test";

import { loadBuildSource } from "../../player/engine-bridge/build-source.js";
import { GeneratedBuildRefused } from "../../src/generated-route.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import type { MalformedTable } from "../helpers/malformed-table.js";
import { buildOfPlan } from "../helpers/player/generated-builds.js";

// The engine's host loads a build as the form (#3027) it asked for and of the code its manifest names: whatever its table
// says against that refuses it before its module is imported, so that it runs nothing here.

const plan = compileValidPlan('say "a", instant\nexit');
const build = buildOfPlan(plan);
const debugBuild = buildOfPlan(plan, "debug");
const { table: release } = build;
const { table: debug } = debugBuild;
const source = (table: string) => ({ ...build, table, module: 'throw new Error("imported");' });
const changed = (table: string, field: string, value: unknown) =>
  JSON.stringify({ ...JSON.parse(table), [field]: value } satisfies MalformedTable);

test("the engine's host refuses a build before it imports the module: of the other form, without event rows, of an older version, or of other code than its manifest names", async () => {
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
  await assert.rejects(
    loadBuildSource(source(changed(release, "version", 1))),
    GeneratedBuildRefused,
  );
  const module = 'throw new Error("imported");';
  for (const other of [
    { plan: `sha256:${"0".repeat(64)}` },
    { planVersion: 1 },
    { generator: 1 },
    { runtimeAbi: 1 },
  ])
    for (const [form, { named, table }] of [
      ["release", build],
      ["debug", debugBuild],
    ] as const)
      await assert.rejects(
        loadBuildSource(
          { named: { ...named, code: { ...named.code, ...other } }, table, module },
          form,
        ),
        {
          name: "TypeError",
          message: "The generated table is of other code than its manifest names.",
        },
        `${form}: ${Object.keys(other)[0]}`,
      );
});
