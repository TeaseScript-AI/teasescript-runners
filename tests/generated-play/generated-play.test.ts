import assert from "node:assert/strict";
import baseTest from "node:test";

import type { InterpreterEvent } from "../../src/runtime/events.js";
import type { GeneratedTable } from "../../src/plan/generated-table.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { playGenerated } from "../helpers/generated-play/generated-play.js";
import { program, say } from "../runtime/entries/hand-written.js";
import { skipping } from "../helpers/core-refusals.js";
import { planAnalyses } from "../../src/plan/plan-analyses.js";

const test = skipping(baseTest, import.meta.url);

// A play of generated code alone (`playGenerated`): what it gives back for a script that fails, and for one its build
// stops at an unadmitted form.

test("a play that fails at run time ends failed, its fault among its events, never as a completed play", async () => {
  // The host's value comes from outside the script, so its index is checked when it runs.
  const plan = compileValidPlan(
    'let n = hostValue\nsay "before"\nsay n[0]\nsay "after"\nexit',
    { globals: ["hostValue"] },
    ["TSV043"],
  );
  const events: InterpreterEvent[] = [];
  const played = await playGenerated({
    plan,
    fresh: { seed: 7, globals: { hostValue: 5 } },
    restoreAtStops: true,
    events,
  });
  assert.equal(played.ended, "failed");
  assert.deepEqual(
    events.flatMap((event) =>
      event.kind === "say" ? [event.text] : event.kind === "runtimeFailure" ? [event.code] : [],
    ),
    ["before", "TSR008"],
  );
});

test("a play whose generated code reaches rt.unadmitted throws, naming the form", async () => {
  // (a module that says "a", then stops at the second say as the stage writes a form it does not admit)
  const { plan, table } = program('say "a", instant\nsay "b", instant\nexit');
  const instruction = plan.instructions.findLastIndex((item) => item.kind === "say");
  const a = say(plan, table, 0, '"a"', 0);
  const module = [
    `const K = JSON.parse(${JSON.stringify(JSON.stringify([a.constant, { form: "instruction:say:paced", instruction }]))});`,
    "export default function program(rt) {",
    "  function file0(fr) {",
    "    try {",
    `      ${a.code}`,
    `      rt.unadmitted(K[1], ${table.place(instruction)});`,
    '      throw new Error("ran past rt.unadmitted");',
    "    } catch (e) {",
    "      rt.fault(e, fr, []);",
    "      throw e;",
    "    }",
    "  }",
    "  return { files: [file0], functions: {} };",
    "}",
  ].join("\n");
  await assert.rejects(
    playGenerated({
      plan,
      generate: () => ({
        module,
        table: { ...table.table(planAnalyses(plan)), unadmitted: "stop" } satisfies GeneratedTable,
      }),
    }),
    /reached rt\.unadmitted for instruction:say:paced/u,
  );
});

test("a run whose events outnumber the arguments one call takes hands every event to the play's sink", async () => {
  const events: InterpreterEvent[] = [];
  const played = await playGenerated({
    plan: compileValidPlan('repeat 130000 {\n  say "x", instant\n}\nexit'),
    events,
  });
  assert.equal(played.ended, "halted");
  assert.equal(events.filter((event) => event.kind === "say").length, 130_000);
});
