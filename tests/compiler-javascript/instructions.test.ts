import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { writeJson } from "../../src/compiler/javascript/json.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import { closing, fault, says, wrongTrace } from "./played.js";
import { EXIT, recordProgram } from "./recording-runtime.js";
import { skipping } from "../helpers/core-refusals.js";
import { placesOf } from "../helpers/plan-facts.js";

const test = skipping(baseTest, import.meta.url);

// Three instructions of the stage (`generate.ts`): an instant `say` without a speaker, `exit` and `end`, their calls
// checked against the runtime entries' convention through a recording `rt`.

function compiled(
  files: Readonly<Record<string, string>>,
  options?: Parameters<typeof compileProject>[1],
): InstructionPlan {
  const result = compileProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    options,
  );
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

function index(plan: InstructionPlan, kind: string): number {
  const found = plan.instructions.findIndex((instruction) => instruction.kind === kind);
  assert.ok(found >= 0, `the plan has a ${kind}`);
  return found;
}

test("an instant say of a literal, then exit, calls say with its text and exit at their places", async () => {
  const plan = compiled({ "main.tease": 'say "x", instant\nexit' });
  const program = generateJavaScript(plan);
  const { calls, returned } = await recordProgram(program);
  assert.equal(returned, EXIT);
  const say = index(plan, "say");
  const exit = index(plan, "exit");
  const instruction = plan.instructions[say]!;
  assert.ok(instruction.kind === "say");
  const places = placesOf(program.table);
  assert.deepEqual(
    calls.map(({ entry, constant, place, values }) => ({ entry, constant, place, values })),
    [
      {
        entry: "say",
        constant: {
          selective: true,
          pacing: "instant",
          skipPolicy: instruction.skipPolicy,
          literal: true,
          text: places.findIndex(
            (place) =>
              place.instruction === say &&
              writeJson(place.span) === writeJson(instruction.value.span),
          ),
          speaker: null,
          prepared: false,
          presentation: false,
          preparedText: false,
        },
        place: places.findIndex(
          (place) =>
            place.instruction === say && writeJson(place.span) === writeJson(instruction.span),
        ),
        values: ["x"],
      },
      {
        entry: "exit",
        constant: null,
        place: places.findIndex(
          (place) =>
            place.instruction === exit &&
            writeJson(place.span) === writeJson(plan.instructions[exit]!.span),
        ),
        values: [],
      },
    ],
  );
  // Each place names its instruction's file.
  for (const { place } of calls) assert.equal(places[place]!.file, 0);
});

test("a literal keeps its characters and its number", async () => {
  for (const [literal, value] of [
    ['"a\\"b\u2028c"', 'a"b\u2028c'],
    ["123456789.25", 123456789.25],
    ["true", true],
    ["null", null],
  ] as const) {
    const { calls } = await recordProgram(
      generateJavaScript(compiled({ "main.tease": `say ${literal}, instant\nexit` })),
    );
    assert.ok(Object.is(calls[0]!.values[0], value), `say ${literal}`);
  }
});

test("an explicit end that a computed goto reaches fails there (V30 §30, TSR066)", async () => {
  // main.tease's own `end` the compiler refuses (TSV052, TSV070); a side file's it only warns of (TSV071).
  const files = { "main.tease": "if g == 0 {\n  goto script(h)\n}\nexit", "side.tease": "end" };
  const plan = compiled(files, { globals: ["h", "g"] });
  const end = plan.files.find((file) => file.path === "side.tease")!.startInstruction;
  assert.equal(plan.instructions[end]!.kind, "end");
  const trace = playTrace({
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh: { seed: 7, globals: { h: "side.tease", g: 0 } },
    operations: [{ kind: "run" }],
  });
  assert.equal(
    wrongTrace(trace, files, [fault("TSR066", "end", "end", { file: "side.tease" })], {
      way: "plain",
    }),
    null,
  );
});

test("a program the stage admits says its text and ends at its exit", async () => {
  const files = { "main.tease": 'say "x", instant\nexit' };
  const plan = compiled(files);
  const trace = playTrace({
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh: { seed: 7 },
    operations: [{ kind: "run" }],
  });
  assert.equal(wrongTrace(trace, files, [...says("x"), closing()], { way: "plain" }), null);
});
