import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { ProgramTable } from "../../src/compiler/javascript/places.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { RUNTIME_ABI } from "../../src/runtime/entries/library.js";
import { skipping } from "../helpers/core-refusals.js";
import { planAnalyses } from "../../src/plan/plan-analyses.js";

const test = skipping(baseTest, import.meta.url);

// The table tells the runtime and Debug where each part of a generated program comes from in the plan.

const FILES: Readonly<Record<string, string>> = {
  "main.tease": [
    "global level = 1",
    "speaker guide {",
    '    firstName: "Ann"',
    "}",
    'let stored: integer = load("stored", default: 0)',
    "function wait2 {",
    "    wait 2 s",
    "}",
    "function quick: integer {",
    "    return 1",
    "}",
    "label top",
    'let tick = timer async hidden 1 s { say "tick", instant }',
    'showPermanentButton "Stop" {',
    "    wait2()",
    "}",
    'let music = playAudio async "music.mp3" {',
    "    at 1 s {",
    '        say "one", instant',
    "    }",
    "    finish {",
    '        say "done", instant',
    "    }",
    "}",
    'call "rooms/side.tease"',
    "exit",
  ].join("\n"),
  "rooms/side.tease": [
    "global function shout {",
    '    say "!", instant',
    "}",
    "global speed = 2",
    "label start",
    "shout()",
    "end",
  ].join("\n"),
};

function compiled(): InstructionPlan {
  const result = compileProject(Object.entries(FILES).map(([path, source]) => ({ path, source })));
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

test("the table names the plan and the runtime level it is for, and has a place in each file", () => {
  const plan = compiled();
  const table = new ProgramTable(plan, "0".repeat(64)).table(planAnalyses(plan));
  assert.equal(table.format, "teasescript-generated-table");
  // The level of the entries it calls, which `loadBuild` requires to be the runtime's own.
  assert.equal(table.runtimeAbi, RUNTIME_ABI);
  assert.equal(table.planSha256, "0".repeat(64));
  for (const file of plan.files)
    assert.ok(
      table.places.includes(file.startInstruction) && table.places.includes(file.entryInstruction),
      file.path,
    );
  // A place that is an operand's own names it; one of a whole instruction names that alone.
  for (const place of table.places)
    if (typeof place !== "number")
      assert.notDeepEqual(place.span, plan.instructions[place.instruction]!.span);
});

test("a place is registered once per instruction and span, before those only the facts name", () => {
  const plan = compiled();
  const table = new ProgramTable(plan, "0".repeat(64));
  const before = table.places.length;
  const say = plan.instructions.findIndex((instruction) => instruction.kind === "say");
  const first = table.place(say);
  assert.equal(first, before);
  assert.equal(table.place(say), first);
  const span = { ...plan.instructions[say]!.span, so: plan.instructions[say]!.span.so + 1 };
  assert.equal(table.place(say, span), before + 1);
  const { places, facts } = table.table(planAnalyses(plan));
  assert.deepEqual(places.slice(before, before + 2), [say, { instruction: say, span }]);
  assert.ok(places.length > before + 2);
  // Written again, it registers nothing more.
  assert.deepEqual(table.table(planAnalyses(plan)).facts, facts);
  assert.equal(table.places.length, places.length);
});
